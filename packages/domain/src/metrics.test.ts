import { describe, expect, test } from "vitest";
import { boardMetrics, execute, workItemMetrics, type Command, type HistoryEntry, type Snapshot } from "./index.ts";

// Root (Level Scheme: Initiative → Story)
// ├── Imaging — Programme Board: "AI triage"
// ├── MRI     — MRI Board: MRI Story under AI triage
// └── CT      — CT Board: CT Story under AI triage
const columns = (boardId: string) => [
  { id: `${boardId}-todo`, name: `${boardId}-todo`, state: "Not Started" as const },
  { id: `${boardId}-doing`, name: `${boardId}-doing`, state: "In Progress" as const },
  { id: `${boardId}-done`, name: `${boardId}-done`, state: "Done" as const },
];
const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "imaging", parentId: "root", name: "imaging" },
      { id: "mri", parentId: "root", name: "mri" },
      { id: "ct", parentId: "root", name: "ct" },
    ],
    grants: [{ id: "g-alice", memberId: "alice", organizationId: "root", role: "Board Manager", delegable: false }],
    systemAdministrators: [],
    accounts: [],
  },
  flow: { dependencies: [],
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
    boards: [
      { id: "programme", organizationId: "imaging", name: "Board", levelId: "initiative", columns: columns("programme") },
      { id: "mri", organizationId: "mri", name: "Board", levelId: "story", columns: columns("mri") },
      { id: "ct", organizationId: "ct", name: "Board", levelId: "story", columns: columns("ct") },
    ],
    workItems: [
      { id: "triage", boardId: "programme", columnId: "programme-todo", parentId: null, archived: false, rank: "b", title: "Work", description: "", owners: [] },
      { id: "mri-1", boardId: "mri", columnId: "mri-todo", parentId: "triage", archived: false, rank: "c", title: "Work", description: "", owners: [] },
      { id: "ct-1", boardId: "ct", columnId: "ct-todo", parentId: "triage", archived: false, rank: "d", title: "Work", description: "", owners: [] },
    ],
  },
};

/** 1 December 2026 plus `n` days, at 09:00 UTC. */
const day = (n: number) => new Date(Date.UTC(2026, 11, 1 + n, 9));
const DAY = 24 * 60 * 60 * 1000;
const move = (workItemId: string, columnId: string): Command => ({ kind: "moveWorkItem", workItemId, columnId });

/** Plays commands as Alice at the given times, returning the final Snapshot and the History they produced. */
function play(...steps: [at: Date, command: Command][]): { snapshot: Snapshot; history: HistoryEntry[] } {
  return steps.reduce(
    ({ snapshot, history }, [at, command]) => {
      const result = execute(snapshot, "alice", command, at);
      if (!result.ok) throw new Error(`Refused ${command.kind}: ${result.reason}`);
      return { snapshot: result.snapshot, history: [...history, ...result.history] };
    },
    { snapshot: start, history: [] as HistoryEntry[] },
  );
}

describe("Cycle Time", () => {
  test("runs from a Work Item's first entry into In Progress to its last entry into Done", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(10), move("mri-1", "mri-done")],
      [day(12), move("mri-1", "mri-doing")],
      [day(20), move("mri-1", "mri-done")],
    );
    expect(workItemMetrics(snapshot, history, "mri-1", day(30)).cycleTime).toBe(19 * DAY);
  });
});

describe("Work Item metrics", () => {
  const reopened = play(
    [day(1), move("mri-1", "mri-doing")],
    [day(10), move("mri-1", "mri-done")],
    [day(12), move("mri-1", "mri-doing")],
  );

  test("each departure from Done counts as a Reopen", () => {
    expect(workItemMetrics(reopened.snapshot, reopened.history, "mri-1", day(15)).reopens).toBe(1);
  });

  test("a Work Item that is not Done has no Cycle Time", () => {
    expect(workItemMetrics(reopened.snapshot, reopened.history, "mri-1", day(15)).cycleTime).toBeUndefined();
  });

  test("Work Item Age counts from the first entry into In Progress, even after a Reopen", () => {
    expect(workItemMetrics(reopened.snapshot, reopened.history, "mri-1", day(15)).age).toBe(14 * DAY);
  });

  test("a Done Work Item has no Work Item Age", () => {
    const done = play([day(1), move("mri-1", "mri-doing")], [day(4), move("mri-1", "mri-done")]);
    expect(workItemMetrics(done.snapshot, done.history, "mri-1", day(15)).age).toBeUndefined();
  });

  test("a Work Item that has not started has no Work Item Age", () => {
    expect(workItemMetrics(start, [], "mri-1", day(15)).age).toBeUndefined();
  });

  test("a parent is measured on its own derived moves", () => {
    const { snapshot, history } = play(
      [day(2), move("mri-1", "mri-doing")],
      [day(3), move("ct-1", "ct-doing")],
      [day(5), move("mri-1", "mri-done")],
      [day(9), move("ct-1", "ct-done")],
    );
    expect(workItemMetrics(snapshot, history, "triage", day(15)).cycleTime).toBe(7 * DAY);
  });

  test("handing a Work Item to another Board does not restart its Cycle Time", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(3), { kind: "moveWorkItemToBoard", workItemId: "mri-1", boardId: "ct" }],
      [day(6), move("mri-1", "ct-done")],
    );
    expect(workItemMetrics(snapshot, history, "mri-1", day(15)).cycleTime).toBe(5 * DAY);
  });

  test("an Archived Work Item has no metrics", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(4), move("mri-1", "mri-done")],
      [day(5), { kind: "archiveWorkItem", workItemId: "mri-1" }],
    );
    expect(workItemMetrics(snapshot, history, "mri-1", day(15))).toEqual({});
  });
});

describe("Board metrics", () => {
  const add = (workItemId: string, columnId: string): Command => ({ kind: "addWorkItem", title: "Work", workItemId, columnId, parentId: null });
  const week1 = [day(0), day(7)] as const;
  const week2 = [day(7), day(14)] as const;

  test("Throughput counts Work Items reaching Done on the Board within the period", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(1), add("mri-2", "mri-doing")],
      [day(3), move("mri-1", "mri-done")],
      [day(8), move("mri-2", "mri-done")],
    );
    expect(boardMetrics(snapshot, history, "mri", ...week1).throughput).toBe(1);
  });

  test("a Reopened Work Item counts only in the period of its last Done", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(3), move("mri-1", "mri-done")],
      [day(9), move("mri-1", "mri-doing")],
      [day(10), move("mri-1", "mri-done")],
    );
    expect([
      boardMetrics(snapshot, history, "mri", ...week1).throughput,
      boardMetrics(snapshot, history, "mri", ...week2).throughput,
    ]).toEqual([0, 1]);
  });

  test("a Reopened Work Item that is not Done again counts in no period", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(3), move("mri-1", "mri-done")],
      [day(9), move("mri-1", "mri-doing")],
    );
    expect(boardMetrics(snapshot, history, "mri", ...week1).throughput).toBe(0);
  });

  test("Throughput counts on the Board where the Work Item reached Done", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(2), { kind: "moveWorkItemToBoard", workItemId: "mri-1", boardId: "ct" }],
      [day(3), move("mri-1", "ct-done")],
    );
    expect([
      boardMetrics(snapshot, history, "mri", ...week1).throughput,
      boardMetrics(snapshot, history, "ct", ...week1).throughput,
    ]).toEqual([0, 1]);
  });

  test("Archived Work Items are excluded from Throughput, past periods included", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(3), move("mri-1", "mri-done")],
      [day(9), { kind: "archiveWorkItem", workItemId: "mri-1" }],
    );
    expect(boardMetrics(snapshot, history, "mri", ...week1).throughput).toBe(0);
  });

  test("WIP counts the Work Items In Progress on the Board at the end of the period", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(1), add("mri-2", "mri-doing")],
      [day(4), { kind: "moveWorkItemToBoard", workItemId: "mri-1", boardId: "ct" }],
    );
    expect([
      boardMetrics(snapshot, history, "mri", day(0), day(2)).wip,
      boardMetrics(snapshot, history, "mri", day(0), day(5)).wip,
    ]).toEqual([2, 1]);
  });

  test("Breaches counts the Board's WIP Limit Breaches within the period", () => {
    const { snapshot, history } = play(
      [day(0), { kind: "setWipLimit", boardId: "mri", columnId: "mri-doing", limit: 1 }],
      [day(1), move("mri-1", "mri-doing")],
      [day(2), add("mri-2", "mri-doing")],
      [day(3), move("mri-2", "mri-done")],
      [day(9), move("mri-2", "mri-doing")],
    );
    expect([
      boardMetrics(snapshot, history, "mri", ...week1).breaches,
      boardMetrics(snapshot, history, "mri", ...week2).breaches,
      boardMetrics(snapshot, history, "ct", ...week1).breaches,
    ]).toEqual([1, 1, 0]);
  });
});

describe("Metrics through Column changes", () => {
  const week1 = [day(0), day(7)] as const;
  const week2 = [day(7), day(14)] as const;
  const addColumn = (id: string, state: "In Progress" | "Done"): Command => ({
    kind: "addColumn",
    boardId: "mri",
    column: { id, name: id, state },
    position: 99,
  });
  const finishedInWeek1 = [
    [day(1), move("mri-1", "mri-doing")],
    [day(3), move("mri-1", "mri-done")],
  ] as [Date, Command][];

  test("moving a Done Work Item to another Done Column does not change its Cycle Time", () => {
    const { snapshot, history } = play(...finishedInWeek1, [day(8), addColumn("mri-shipped", "Done")], [day(9), move("mri-1", "mri-shipped")]);
    expect(workItemMetrics(snapshot, history, "mri-1", day(15)).cycleTime).toBe(2 * DAY);
  });

  test("removing a Done Column does not move its Work Items' Throughput to a later period", () => {
    const { snapshot, history } = play(
      ...finishedInWeek1,
      [day(8), addColumn("mri-shipped", "Done")],
      [day(9), { kind: "removeColumn", columnId: "mri-done", destinationColumnId: "mri-shipped" }],
    );
    expect([
      boardMetrics(snapshot, history, "mri", ...week1).throughput,
      boardMetrics(snapshot, history, "mri", ...week2).throughput,
    ]).toEqual([1, 0]);
  });

  test("WIP before a Column was removed still counts the Work Items that were in it", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(4), addColumn("mri-building", "In Progress")],
      [day(5), { kind: "removeColumn", columnId: "mri-doing", destinationColumnId: "mri-building" }],
    );
    expect(boardMetrics(snapshot, history, "mri", day(0), day(2)).wip).toBe(1);
  });
});

describe("A Board's Cycle Times", () => {
  const week = [day(0), day(7)] as const;

  test("are those of the Work Items its Throughput counts", () => {
    const { snapshot, history } = play(
      [day(1), move("mri-1", "mri-doing")],
      [day(4), move("mri-1", "mri-done")],
      [day(2), move("ct-1", "ct-doing")],
    );
    expect([boardMetrics(snapshot, history, "mri", ...week).cycleTimes, boardMetrics(snapshot, history, "ct", ...week).cycleTimes]).toEqual([
      [3 * DAY],
      [],
    ]);
  });

  test("leave out a Work Item that went straight to Done, which has no Cycle Time", () => {
    const { snapshot, history } = play([day(1), move("mri-1", "mri-done")]);
    const metrics = boardMetrics(snapshot, history, "mri", ...week);
    expect([metrics.throughput, metrics.cycleTimes]).toEqual([1, []]);
  });
});

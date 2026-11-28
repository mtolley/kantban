import { describe, expect, test } from "vitest";
import { boardMetrics, dependenciesOf, execute, workItemMetrics, type Command, type HistoryEntry, type Snapshot } from "./index.ts";

// Root (Level Scheme: Initiative → Story)
// ├── MRI     — MRI Board: m1, and Initiative board with i1 (parent of m1)
// ├── CT      — CT Board: c1
// └── Finance — Finance Board: f1
// Carl contributes in MRI and views CT; he cannot see Finance. Sam is a System Administrator.
const columns = (boardId: string) => [
  { id: `${boardId}-todo`, name: "To do", state: "Not Started" as const },
  { id: `${boardId}-doing`, name: "Doing", state: "In Progress" as const },
  { id: `${boardId}-done`, name: "Done", state: "Done" as const },
];
const board = (id: string, organizationId: string, levelId = "story") => ({ id, name: id, organizationId, levelId, columns: columns(id) });
const item = (id: string, boardId: string, columnId: string, parentId: string | null = null) => ({
  id,
  boardId,
  columnId,
  parentId,
  archived: false,
  rank: "V",
  title: id,
  description: "",
  owners: [],
});

const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "mri", parentId: "root", name: "mri" },
      { id: "ct", parentId: "root", name: "ct" },
      { id: "finance", parentId: "root", name: "finance" },
    ],
    grants: [
      { id: "g-carl-mri", memberId: "carl", organizationId: "mri", role: "Contributor", delegable: false },
      { id: "g-carl-ct", memberId: "carl", organizationId: "ct", role: "Viewer", delegable: false },
    ],
    systemAdministrators: ["sam"],
    accounts: [],
  },
  flow: {
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
    boards: [board("initiatives", "mri", "initiative"), board("mri", "mri"), board("ct", "ct"), board("fin", "finance")],
    workItems: [
      item("i1", "initiatives", "initiatives-doing"),
      item("m1", "mri", "mri-doing", "i1"),
      item("c1", "ct", "ct-todo"),
      item("f1", "fin", "fin-todo"),
    ],
    dependencies: [],
  },
};

/** 1 December 2026 plus `n` days, at 09:00 UTC. */
const day = (n: number) => new Date(Date.UTC(2026, 11, 1 + n, 9));
const DAY = 24 * 60 * 60 * 1000;
const depend = (dependencyId: string, dependentId: string, dependsOnId: string): Command => ({
  kind: "addDependency",
  dependencyId,
  dependentId,
  dependsOnId,
});

function play(from: Snapshot, ...steps: [at: Date, actor: string, command: Command][]): { snapshot: Snapshot; history: HistoryEntry[] } {
  return steps.reduce(
    ({ snapshot, history }, [at, actor, command]) => {
      const result = execute(snapshot, actor, command, at);
      if (!result.ok) throw new Error(`${actor} was refused ${command.kind}: ${result.reason}`);
      return { snapshot: result.snapshot, history: [...history, ...result.history] };
    },
    { snapshot: from, history: [] as HistoryEntry[] },
  );
}

const linked = play(start, [day(1), "carl", depend("d1", "m1", "c1")]);

describe("Creating and removing Dependencies", () => {
  test("a Contributor can make their Work Item depend on one they can see in another Organization", () => {
    expect(linked.snapshot.flow.dependencies).toEqual([{ id: "d1", dependentId: "m1", dependsOnId: "c1" }]);
  });

  test("the Work Item depended on must be visible to the creator", () => {
    expect(execute(start, "carl", depend("d1", "m1", "f1"), day(1))).toMatchObject({ ok: false });
  });

  test("creating a Dependency requires Contributor on the dependent Work Item's Organization", () => {
    expect(execute(start, "carl", depend("d1", "c1", "m1"), day(1))).toMatchObject({ ok: false });
  });

  test("a Work Item cannot depend on itself", () => {
    expect(execute(start, "sam", depend("d1", "m1", "m1"), day(1))).toMatchObject({ ok: false });
  });

  test("Dependencies cannot form a cycle", () => {
    const chain = play(start, [day(1), "sam", depend("d1", "m1", "c1")], [day(1), "sam", depend("d2", "c1", "f1")]).snapshot;
    expect(execute(chain, "sam", depend("d3", "f1", "m1"), day(1))).toMatchObject({ ok: false, reason: expect.stringMatching(/cycle/) });
  });

  test("the same Dependency cannot be made twice", () => {
    expect(execute(linked.snapshot, "carl", depend("d2", "m1", "c1"), day(1))).toMatchObject({ ok: false });
  });

  test("a Dependency can be removed", () => {
    const { snapshot } = play(linked.snapshot, [day(2), "carl", { kind: "removeDependency", dependencyId: "d1" }]);
    expect(snapshot.flow.dependencies).toEqual([]);
  });

  test("Dependencies are recorded in History", () => {
    const { history } = play(linked.snapshot, [day(2), "carl", { kind: "removeDependency", dependencyId: "d1" }]);
    expect([...linked.history, ...history]).toMatchObject([
      { kind: "dependencyAdded", dependencyId: "d1", dependentId: "m1", dependsOnId: "c1" },
      { kind: "dependencyRemoved", dependencyId: "d1", dependentId: "m1", dependsOnId: "c1" },
    ]);
  });

  test("an open Dependency never stops work moving", () => {
    expect(execute(linked.snapshot, "carl", { kind: "moveWorkItem", workItemId: "m1", columnId: "mri-done" }, day(2))).toMatchObject({
      ok: true,
    });
  });
});

describe("Open Dependency metrics", () => {
  const move = (workItemId: string, columnId: string): Command => ({ kind: "moveWorkItem", workItemId, columnId });

  test("a Work Item reports how long each of its open Dependencies has been open", () => {
    expect(workItemMetrics(linked.snapshot, linked.history, "m1", day(5)).openDependencies).toEqual([4 * DAY]);
  });

  test("open Dependencies roll up to ancestors", () => {
    expect(workItemMetrics(linked.snapshot, linked.history, "i1", day(5)).openDependencies).toEqual([4 * DAY]);
  });

  test("a Dependency is no longer open once the Work Item it depends on is Done", () => {
    const done = play(linked.snapshot, [day(3), "sam", move("c1", "ct-done")]);
    expect(workItemMetrics(done.snapshot, [...linked.history, ...done.history], "m1", day(5)).openDependencies).toEqual([]);
  });

  test("a Dependency opens again when the Work Item it depends on Reopens, and its age counts from then", () => {
    const reopened = play(linked.snapshot, [day(3), "sam", move("c1", "ct-done")], [day(4), "sam", move("c1", "ct-doing")]);
    expect(workItemMetrics(reopened.snapshot, [...linked.history, ...reopened.history], "m1", day(6)).openDependencies).toEqual([2 * DAY]);
  });

  test("a Board reports the open Dependencies of its Work Items at the end of the period", () => {
    expect([
      boardMetrics(linked.snapshot, linked.history, "mri", day(0), day(5)).openDependencies,
      boardMetrics(linked.snapshot, linked.history, "ct", day(0), day(5)).openDependencies,
    ]).toEqual([[4 * DAY], []]);
  });

  test("a Dependency removed later still counts for earlier periods", () => {
    const removed = play(linked.snapshot, [day(6), "carl", { kind: "removeDependency", dependencyId: "d1" }]);
    expect(
      boardMetrics(removed.snapshot, [...linked.history, ...removed.history], "mri", day(0), day(5)).openDependencies,
    ).toEqual([4 * DAY]);
  });
});

describe("The Dependencies touching a Work Item", () => {
  const move = (workItemId: string, columnId: string): Command => ({ kind: "moveWorkItem", workItemId, columnId });

  test("show on both sides, each marked open while the Work Item depended on is not Done", () => {
    expect([dependenciesOf(linked.snapshot.flow, "m1"), dependenciesOf(linked.snapshot.flow, "c1")]).toEqual([
      { waitingOn: [{ id: "d1", workItemId: "c1", open: true }], neededBy: [] },
      { waitingOn: [], neededBy: [{ id: "d1", workItemId: "m1", open: true }] },
    ]);
  });

  test("are no longer open once the Work Item depended on is Done", () => {
    const done = play(linked.snapshot, [day(3), "sam", move("c1", "ct-done")]);
    expect(dependenciesOf(done.snapshot.flow, "m1").waitingOn).toEqual([{ id: "d1", workItemId: "c1", open: false }]);
  });

  test("leave out those whose other Work Item is Archived", () => {
    const archived = play(linked.snapshot, [day(3), "sam", { kind: "archiveWorkItem", workItemId: "c1" }]);
    expect(dependenciesOf(archived.snapshot.flow, "m1")).toEqual({ waitingOn: [], neededBy: [] });
  });
});

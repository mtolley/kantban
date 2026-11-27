import { describe, expect, test } from "vitest";
import { execute, workItemsIn, type Command, type HistoryEntry, type Snapshot } from "./index.ts";

// Root (Level Scheme: Initiative → Story)
// ├── Imaging — Programme Board
// └── MRI     — MRI Board, and a second Story Board for hand-overs
// Carl contributes everywhere; Vic only views.
const columns = (boardId: string) => [
  { id: `${boardId}-todo`, name: "To do", state: "Not Started" as const },
  { id: `${boardId}-doing`, name: "Doing", state: "In Progress" as const },
  { id: `${boardId}-review`, name: "Review", state: "In Progress" as const },
  { id: `${boardId}-done`, name: "Done", state: "Done" as const },
];
const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "imaging", parentId: "root", name: "imaging" },
      { id: "mri", parentId: "root", name: "mri" },
    ],
    grants: [
      { id: "g-carl", memberId: "carl", organizationId: "root", role: "Board Manager", delegable: false },
      { id: "g-vic", memberId: "vic", organizationId: "root", role: "Viewer", delegable: false },
    ],
    systemAdministrators: [],
    accounts: [],
  },
  flow: { dependencies: [],
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
    boards: [
      { id: "programme", name: "Programme", organizationId: "imaging", levelId: "initiative", columns: columns("programme") },
      { id: "mri", name: "MRI", organizationId: "mri", levelId: "story", columns: columns("mri") },
      { id: "other", name: "Other", organizationId: "mri", levelId: "story", columns: columns("other") },
    ],
    workItems: [],
  },
};

const at = new Date("2026-12-01T09:00:00Z");
const add = (workItemId: string, columnId: string, parentId: string | null = null): Command => ({
  kind: "addWorkItem", title: "Work",
  workItemId,
  columnId,
  parentId,
});

/** Plays commands as Carl, failing the test if any is refused. */
function play(from: Snapshot, ...commands: Command[]): { snapshot: Snapshot; history: HistoryEntry[] } {
  return commands.reduce(
    ({ snapshot, history }, command) => {
      const result = execute(snapshot, "carl", command, at);
      if (!result.ok) throw new Error(`Refused ${command.kind}: ${result.reason}`);
      return { snapshot: result.snapshot, history: [...history, ...result.history] };
    },
    { snapshot: from, history: [] as HistoryEntry[] },
  );
}

const queue = play(start, add("s1", "mri-todo"), add("s2", "mri-todo"), add("s3", "mri-todo")).snapshot;

describe("Order within a Column", () => {
  test("added Work Items join the bottom of the Column", () => {
    expect(workItemsIn(queue, "mri-todo")).toEqual(["s1", "s2", "s3"]);
  });

  const reorder = (workItemId: string, beforeWorkItemId: string | null): Command => ({
    kind: "reorderWorkItem",
    workItemId,
    beforeWorkItemId,
  });

  test("a Work Item can be placed before another in its Column", () => {
    expect(workItemsIn(play(queue, reorder("s3", "s1")).snapshot, "mri-todo")).toEqual(["s3", "s1", "s2"]);
  });

  test("a Work Item can be placed between two others", () => {
    expect(workItemsIn(play(queue, reorder("s1", "s3")).snapshot, "mri-todo")).toEqual(["s2", "s1", "s3"]);
  });

  test("a Work Item can be sent to the bottom of its Column", () => {
    expect(workItemsIn(play(queue, reorder("s1", null)).snapshot, "mri-todo")).toEqual(["s2", "s3", "s1"]);
  });

  test("200 Work Items each jumping to the top keep a consistent order", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `t${i}`);
    const commands = ids.flatMap((id, i) => [add(id, "mri-todo"), reorder(id, i === 0 ? "s1" : ids[i - 1]!)]);
    expect(workItemsIn(play(queue, ...commands).snapshot, "mri-todo")).toEqual([...[...ids].reverse(), "s1", "s2", "s3"]);
  });

  test("200 Work Items each squeezed into the same gap keep a consistent order", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `u${i}`);
    const commands = ids.flatMap((id) => [add(id, "mri-todo"), reorder(id, "s2")]);
    expect(workItemsIn(play(queue, ...commands).snapshot, "mri-todo")).toEqual(["s1", ...ids, "s2", "s3"]);
  });

  test("a Work Item can only be placed before one in the same Column", () => {
    const withOther = play(queue, add("x1", "mri-doing")).snapshot;
    expect(execute(withOther, "carl", reorder("s1", "x1"), at)).toMatchObject({ ok: false });
  });

  test("reordering requires Contributor", () => {
    expect(execute(queue, "vic", reorder("s3", "s1"), at)).toMatchObject({ ok: false });
  });

  test("reordering is recorded in History", () => {
    expect(execute(queue, "carl", reorder("s3", "s1"), at)).toMatchObject({
      ok: true,
      history: [{ kind: "workItemReordered", workItemId: "s3", columnId: "mri-todo", beforeWorkItemId: "s1" }],
    });
  });

  test("Archived Work Items leave the queue", () => {
    expect(workItemsIn(play(queue, { kind: "archiveWorkItem", workItemId: "s2" }).snapshot, "mri-todo")).toEqual(["s1", "s3"]);
  });
});

describe("Arriving in a Column", () => {
  // Doing already holds d1 and d2, in that order.
  const busy = play(queue, add("d1", "mri-doing"), add("d2", "mri-doing")).snapshot;

  test("a Work Item moved into a Column joins the bottom", () => {
    const { snapshot } = play(busy, { kind: "moveWorkItem", workItemId: "s1", columnId: "mri-doing" });
    expect(workItemsIn(snapshot, "mri-doing")).toEqual(["d1", "d2", "s1"]);
  });

  test("a Work Item can be dropped at a chosen spot in another Column", () => {
    const { snapshot } = play(busy, { kind: "moveWorkItem", workItemId: "s1", columnId: "mri-doing", beforeWorkItemId: "d2" });
    expect(workItemsIn(snapshot, "mri-doing")).toEqual(["d1", "s1", "d2"]);
  });

  test("a parent moved by a change in its derived State joins the bottom", () => {
    const { snapshot } = play(
      start,
      add("i9", "programme-doing"),
      add("i1", "programme-todo"),
      add("c1", "mri-todo", "i1"),
      { kind: "moveWorkItem", workItemId: "c1", columnId: "mri-doing" },
    );
    expect(workItemsIn(snapshot, "programme-doing")).toEqual(["i9", "i1"]);
  });

  test("a Work Item handed to another Board joins the bottom", () => {
    const { snapshot } = play(
      busy,
      add("o1", "other-doing"),
      { kind: "moveWorkItemToBoard", workItemId: "d1", boardId: "other" },
    );
    expect(workItemsIn(snapshot, "other-doing")).toEqual(["o1", "d1"]);
  });

  test("Work Items relocated by a Column removal join the bottom in their existing order", () => {
    const { snapshot } = play(
      busy,
      add("r1", "mri-review"),
      { kind: "reorderWorkItem", workItemId: "d2", beforeWorkItemId: "d1" },
      { kind: "removeColumn", columnId: "mri-doing", destinationColumnId: "mri-review" },
    );
    expect(workItemsIn(snapshot, "mri-review")).toEqual(["r1", "d2", "d1"]);
  });
});

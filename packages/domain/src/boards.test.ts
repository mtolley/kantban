import { describe, expect, test } from "vitest";
import { columnOf, execute, type Command, type HistoryEntry, type Snapshot } from "./index.ts";

// Root (Level Scheme: Initiative → Story)
// └── MRI
// Bea is a Board Manager in MRI; Carl is a Contributor there.
const empty: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "mri", parentId: "root", name: "mri" },
    ],
    grants: [
      { id: "g-bea", memberId: "bea", organizationId: "mri", role: "Board Manager", delegable: false },
      { id: "g-carl", memberId: "carl", organizationId: "mri", role: "Contributor", delegable: false },
    ],
    systemAdministrators: [],
    accounts: [],
  },
  flow: { dependencies: [],
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
    boards: [],
    workItems: [],
  },
};

const at = new Date("2026-12-01T09:00:00Z");

const createMriBoard: Extract<Command, { kind: "createBoard" }> = {
  kind: "createBoard",
  boardId: "mri-board",
  name: "MRI Stories",
  organizationId: "mri",
  levelId: "story",
  columns: [
    { id: "todo", name: "To do", state: "Not Started" },
    { id: "doing", name: "Doing", state: "In Progress" },
    { id: "review", name: "Review", state: "In Progress" },
    { id: "done", name: "Done", state: "Done" },
  ],
};

/** Plays commands in order as the given Members, failing the test if any is refused. */
function play(start: Snapshot, ...steps: [actor: string, command: Command][]): { snapshot: Snapshot; history: HistoryEntry[] } {
  return steps.reduce(
    ({ snapshot, history }, [actor, command]) => {
      const result = execute(snapshot, actor, command, at);
      if (!result.ok) throw new Error(`${actor} was refused ${command.kind}: ${result.reason}`);
      return { snapshot: result.snapshot, history: [...history, ...result.history] };
    },
    { snapshot: start, history: [] as HistoryEntry[] },
  );
}

describe("Creating Boards", () => {
  test("a Board Manager can create a Board that work can then be added to", () => {
    const { snapshot } = play(empty, ["bea", createMriBoard]);
    expect(
      execute(snapshot, "carl", { kind: "addWorkItem", title: "Work", workItemId: "s1", columnId: "todo", parentId: null }, at),
    ).toMatchObject({ ok: true });
  });

  test("a Contributor cannot create Boards", () => {
    expect(execute(empty, "carl", createMriBoard, at)).toMatchObject({ ok: false });
  });

  test("a Board must have a Column for every State", () => {
    const noDone = { ...createMriBoard, columns: createMriBoard.columns.filter((c) => c.state !== "Done") };
    expect(execute(empty, "bea", noDone, at)).toMatchObject({ ok: false, reason: expect.stringMatching(/Done/) });
  });

  test("a Board's Level must belong to the Level Scheme that applies to its Organization", () => {
    expect(execute(empty, "bea", { ...createMriBoard, levelId: "epic" }, at)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Level/),
    });
  });

  test("Board and Column identities cannot be reused", () => {
    const { snapshot } = play(empty, ["bea", createMriBoard]);
    expect(execute(snapshot, "bea", { ...createMriBoard, boardId: "another" }, at)).toMatchObject({ ok: false });
  });

  test("creating a Board is recorded in History", () => {
    expect(execute(empty, "bea", createMriBoard, at)).toMatchObject({
      ok: true,
      history: [{ at, actor: "bea", kind: "boardCreated", boardId: "mri-board", organizationId: "mri", levelId: "story" }],
    });
  });
});

describe("Configuring Columns", () => {
  const withWork = play(
    empty,
    ["bea", createMriBoard],
    ["carl", { kind: "addWorkItem", title: "Work", workItemId: "s1", columnId: "doing", parentId: null }],
  ).snapshot;
  const columnsOf = (snapshot: Snapshot) => snapshot.flow.boards.find((b) => b.id === "mri-board")?.columns ?? [];

  test("an added Column can receive work", () => {
    const { snapshot } = play(withWork, [
      "bea",
      { kind: "addColumn", boardId: "mri-board", column: { id: "testing", name: "Testing", state: "In Progress" }, position: 3 },
    ]);
    expect(execute(snapshot, "carl", { kind: "moveWorkItem", workItemId: "s1", columnId: "testing" }, at)).toMatchObject({ ok: true });
  });

  test("an added Column goes where the Board Manager puts it", () => {
    const { snapshot } = play(withWork, [
      "bea",
      { kind: "addColumn", boardId: "mri-board", column: { id: "testing", name: "Testing", state: "In Progress" }, position: 3 },
    ]);
    expect(columnsOf(snapshot).map((c) => c.id)).toEqual(["todo", "doing", "review", "testing", "done"]);
  });

  test("a Column can be renamed", () => {
    const { snapshot } = play(withWork, ["bea", { kind: "renameColumn", columnId: "review", name: "Peer review" }]);
    expect(columnsOf(snapshot).find((c) => c.id === "review")?.name).toBe("Peer review");
  });

  test("Columns can be reordered", () => {
    const { snapshot } = play(withWork, [
      "bea",
      { kind: "reorderColumns", boardId: "mri-board", columnIds: ["todo", "review", "doing", "done"] },
    ]);
    expect(columnsOf(snapshot).map((c) => c.id)).toEqual(["todo", "review", "doing", "done"]);
  });

  test("a reorder must name every Column of the Board exactly once", () => {
    expect(
      execute(withWork, "bea", { kind: "reorderColumns", boardId: "mri-board", columnIds: ["todo", "doing", "done"] }, at),
    ).toMatchObject({ ok: false });
  });

  test("an empty Column's State can be changed", () => {
    const { snapshot } = play(withWork, ["bea", { kind: "remapColumn", columnId: "review", state: "Done" }]);
    expect(columnsOf(snapshot).find((c) => c.id === "review")?.state).toBe("Done");
  });

  test("a Column's State cannot be changed while it holds Work Items", () => {
    expect(execute(withWork, "bea", { kind: "remapColumn", columnId: "doing", state: "Done" }, at)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/empty/),
    });
  });

  test("a Column's State cannot be changed if that would leave a State with no Column", () => {
    expect(execute(withWork, "bea", { kind: "remapColumn", columnId: "todo", state: "In Progress" }, at)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Not Started/),
    });
  });

  test("a Contributor cannot configure Columns", () => {
    expect(execute(withWork, "carl", { kind: "renameColumn", columnId: "review", name: "Peer review" }, at)).toMatchObject({
      ok: false,
    });
  });

  test("Column changes are recorded in History", () => {
    const { history } = play(
      withWork,
      ["bea", { kind: "addColumn", boardId: "mri-board", column: { id: "testing", name: "Testing", state: "In Progress" }, position: 3 }],
      ["bea", { kind: "renameColumn", columnId: "testing", name: "QA" }],
      ["bea", { kind: "reorderColumns", boardId: "mri-board", columnIds: ["todo", "doing", "testing", "review", "done"] }],
      ["bea", { kind: "remapColumn", columnId: "testing", state: "Done" }],
    );
    expect(history.map((h) => h.kind)).toEqual(["columnAdded", "columnRenamed", "columnsReordered", "columnRemapped"]);
  });
});

describe("Removing Columns", () => {
  const withWork = play(
    empty,
    ["bea", createMriBoard],
    ["carl", { kind: "addWorkItem", title: "Work", workItemId: "s1", columnId: "doing", parentId: null }],
  ).snapshot;
  const removeDoing = { kind: "removeColumn", columnId: "doing", destinationColumnId: "review" } as const;

  test("a removed Column's Work Items move to the chosen Column", () => {
    expect(columnOf(play(withWork, ["bea", removeDoing]).snapshot.flow, "s1")).toBe("review");
  });

  test("each move and the removal are recorded in History", () => {
    expect(execute(withWork, "bea", removeDoing, at)).toMatchObject({
      ok: true,
      history: [
        { kind: "workItemMoved", workItemId: "s1", derived: false, from: { columnId: "doing" }, to: { columnId: "review" } },
        { kind: "columnRemoved", boardId: "mri-board", columnId: "doing", destinationColumnId: "review" },
      ],
    });
  });

  test("Work Items can only be sent to a Column of the same State", () => {
    expect(
      execute(withWork, "bea", { kind: "removeColumn", columnId: "doing", destinationColumnId: "done" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/same State/) });
  });

  test("the last Column for a State cannot be removed", () => {
    expect(
      execute(withWork, "bea", { kind: "removeColumn", columnId: "todo", destinationColumnId: "doing" }, at),
    ).toMatchObject({ ok: false });
  });
});

describe("WIP Limits and Breaches", () => {
  const board = play(empty, ["bea", createMriBoard]).snapshot;
  const add = (workItemId: string, columnId: string): [string, Command] => [
    "carl",
    { kind: "addWorkItem", title: "Work", workItemId, columnId, parentId: null },
  ];
  const limitDoing = (limit: number | null): [string, Command] => [
    "bea",
    { kind: "setWipLimit", boardId: "mri-board", columnId: "doing", limit },
  ];
  const breaches = (history: HistoryEntry[]) => history.filter((h) => h.kind === "wipLimitBreached");

  test("exceeding a Column's WIP Limit is allowed", () => {
    const { snapshot } = play(board, limitDoing(1), add("s1", "doing"));
    expect(execute(snapshot, "carl", { kind: "addWorkItem", title: "Work", workItemId: "s2", columnId: "doing", parentId: null }, at)).toMatchObject({
      ok: true,
    });
  });

  test("first exceeding a Column's WIP Limit records a Breach", () => {
    const { history } = play(board, limitDoing(1), add("s1", "doing"), add("s2", "doing"));
    expect(breaches(history)).toMatchObject([{ kind: "wipLimitBreached", boardId: "mri-board", columnId: "doing", limit: 1, count: 2 }]);
  });

  test("going further over the limit does not record another Breach", () => {
    const { history } = play(board, limitDoing(1), add("s1", "doing"), add("s2", "doing"), add("s3", "doing"));
    expect(breaches(history)).toHaveLength(1);
  });

  test("going over again after dropping back to the limit records another Breach", () => {
    const { history } = play(
      board,
      limitDoing(1),
      add("s1", "doing"),
      add("s2", "doing"),
      ["carl", { kind: "moveWorkItem", workItemId: "s2", columnId: "done" }],
      ["carl", { kind: "moveWorkItem", workItemId: "s2", columnId: "doing" }],
    );
    expect(breaches(history)).toHaveLength(2);
  });

  test("lowering a limit below the current count records a Breach", () => {
    const { history } = play(board, add("s1", "doing"), add("s2", "doing"), limitDoing(1));
    expect(breaches(history)).toHaveLength(1);
  });

  test("a Board WIP Limit counts only Work Items that are In Progress", () => {
    const { history } = play(
      board,
      ["bea", { kind: "setWipLimit", boardId: "mri-board", limit: 1 }],
      add("s1", "doing"),
      add("s2", "todo"),
      add("s3", "done"),
      ["carl", { kind: "moveWorkItem", workItemId: "s2", columnId: "review" }],
    );
    expect(breaches(history)).toMatchObject([{ boardId: "mri-board", limit: 1, count: 2 }]);
    expect(breaches(history)[0]).not.toHaveProperty("columnId");
  });

  test("a derived move can cause a Breach", () => {
    // Initiatives on a Programme Board limited to one In Progress; the second starts when its Story does.
    const programme: Command = {
      kind: "createBoard",
      boardId: "programme",
      name: "Programme",
      organizationId: "mri",
      levelId: "initiative",
      columns: [
        { id: "p-todo", name: "Funnel", state: "Not Started" },
        { id: "p-doing", name: "Active", state: "In Progress" },
        { id: "p-done", name: "Done", state: "Done" },
      ],
    };
    const { history } = play(
      board,
      ["bea", programme],
      ["bea", { kind: "setWipLimit", boardId: "programme", columnId: "p-doing", limit: 1 }],
      ["carl", { kind: "addWorkItem", title: "Work", workItemId: "i1", columnId: "p-doing", parentId: null }],
      ["carl", { kind: "addWorkItem", title: "Work", workItemId: "i2", columnId: "p-todo", parentId: null }],
      ["carl", { kind: "addWorkItem", title: "Work", workItemId: "s1", columnId: "todo", parentId: "i2" }],
      ["carl", { kind: "moveWorkItem", workItemId: "s1", columnId: "doing" }],
    );
    expect(breaches(history)).toMatchObject([{ boardId: "programme", columnId: "p-doing", count: 2 }]);
  });

  test("setting a WIP Limit is recorded and needs a Board Manager", () => {
    expect([
      execute(board, "bea", { kind: "setWipLimit", boardId: "mri-board", columnId: "doing", limit: 3 }, at),
      execute(board, "carl", { kind: "setWipLimit", boardId: "mri-board", columnId: "doing", limit: 3 }, at),
    ]).toMatchObject([
      { ok: true, history: [{ kind: "wipLimitSet", boardId: "mri-board", columnId: "doing", limit: 3 }] },
      { ok: false },
    ]);
  });
});

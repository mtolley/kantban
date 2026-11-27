import { describe, expect, test } from "vitest";
import { columnOf, executeFlow, stateOf, type Flow, type FlowCommand, type Rights } from "./index.ts";

// Root (Level Scheme: Initiative → Story)
// ├── Imaging  — Programme Board (Initiatives)
// ├── MRI      — MRI Board (Stories)
// └── CT       — CT Board (Stories)
const rights: Rights = {
  organizations: [
    { id: "root", parentId: null },
    { id: "imaging", parentId: "root" },
    { id: "mri", parentId: "root" },
    { id: "ct", parentId: "root" },
  ],
  grants: [{ id: "g-alice", memberId: "alice", organizationId: "root", role: "Contributor", delegable: false }],
  systemAdministrators: [],
};

const flow: Flow = {
  levelSchemes: [{ id: "scheme", organizationId: "root", levels: ["initiative", "story"] }],
  boards: [
    {
      id: "programme",
      organizationId: "imaging",
      levelId: "initiative",
      columns: [
        { id: "backlog", state: "Not Started" },
        { id: "discovery", state: "In Progress" },
        { id: "delivery", state: "In Progress" },
        { id: "shipped", state: "Done" },
      ],
    },
    {
      id: "mri-board",
      organizationId: "mri",
      levelId: "story",
      columns: [
        { id: "mri-todo", state: "Not Started" },
        { id: "mri-doing", state: "In Progress" },
        { id: "mri-done", state: "Done" },
      ],
    },
    {
      id: "ct-board",
      organizationId: "ct",
      levelId: "story",
      columns: [
        { id: "ct-todo", state: "Not Started" },
        { id: "ct-doing", state: "In Progress" },
        { id: "ct-done", state: "Done" },
      ],
    },
  ],
  workItems: [
    { id: "triage", boardId: "programme", columnId: "backlog", parentId: null, archived: false },
    { id: "mri-1", boardId: "mri-board", columnId: "mri-todo", parentId: "triage", archived: false },
    { id: "ct-1", boardId: "ct-board", columnId: "ct-todo", parentId: "triage", archived: false },
  ],
};

const at = new Date("2026-12-01T09:00:00Z");

/** Runs commands as Alice in order, failing the test if any is refused. */
function run(start: Flow, ...commands: FlowCommand[]): Flow {
  return commands.reduce((current, command) => {
    const result = executeFlow(rights, current, "alice", command, at);
    if (!result.ok) throw new Error(`Refused ${command.kind}: ${result.reason}`);
    return result.flow;
  }, start);
}

describe("Moving Work Items", () => {
  test("a Work Item without children takes the State of the Column it is moved into", () => {
    const after = run(flow, { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" });
    expect(stateOf(after, "mri-1")).toBe("In Progress");
  });
});

describe("Derived State", () => {
  const startMri = { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" } as const;
  const finishMri = { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-done" } as const;
  const finishCt = { kind: "moveWorkItem", workItemId: "ct-1", columnId: "ct-done" } as const;

  test("a parent is In Progress once any child, in any Organization, is In Progress", () => {
    expect(stateOf(run(flow, startMri), "triage")).toBe("In Progress");
  });

  test("a parent whose derived State changes moves to the first Column for that State", () => {
    expect(columnOf(run(flow, startMri), "triage")).toBe("discovery");
  });

  test("a parent stays In Progress while only some of its children are Done", () => {
    expect(stateOf(run(flow, finishMri), "triage")).toBe("In Progress");
  });

  test("a parent is Done once all its children are Done", () => {
    expect(stateOf(run(flow, finishMri, finishCt), "triage")).toBe("Done");
  });
});

describe("History", () => {
  test("a move records the moved Work Item and every ancestor whose derived State changed", () => {
    const result = executeFlow(rights, flow, "alice", { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" }, at);
    expect(result).toMatchObject({
      ok: true,
      history: [
        {
          at, actor: "alice", kind: "workItemMoved", workItemId: "mri-1", derived: false,
          from: { columnId: "mri-todo", state: "Not Started" }, to: { columnId: "mri-doing", state: "In Progress" },
        },
        {
          at, actor: "alice", kind: "workItemMoved", workItemId: "triage", derived: true,
          from: { columnId: "backlog", state: "Not Started" }, to: { columnId: "discovery", state: "In Progress" },
        },
      ],
    });
  });

  test("an ancestor whose derived State does not change gets no History entry", () => {
    const started = run(flow, { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" });
    const result = executeFlow(rights, started, "alice", { kind: "moveWorkItem", workItemId: "ct-1", columnId: "ct-doing" }, at);
    expect(result).toMatchObject({ ok: true, history: [{ workItemId: "ct-1" }] });
    expect(result.ok && result.history).toHaveLength(1);
  });
});

describe("Moving rules", () => {
  const started = run(flow, { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" });

  test("a parent can be dragged between Columns of its current State", () => {
    const after = run(started, { kind: "moveWorkItem", workItemId: "triage", columnId: "delivery" });
    expect(columnOf(after, "triage")).toBe("delivery");
  });

  test("a parent cannot be dragged into a Column of a different State", () => {
    expect(
      executeFlow(rights, started, "alice", { kind: "moveWorkItem", workItemId: "triage", columnId: "shipped" }, at),
    ).toMatchObject({ ok: false });
  });

  test("a Work Item cannot be moved into a Column of another Board", () => {
    expect(
      executeFlow(rights, flow, "alice", { kind: "moveWorkItem", workItemId: "mri-1", columnId: "ct-doing" }, at),
    ).toMatchObject({ ok: false });
  });

  test("moving a Work Item requires Contributor on its Board's Organization", () => {
    const viewerOnly: Rights = {
      ...rights,
      grants: [{ id: "g-vic", memberId: "vic", organizationId: "root", role: "Viewer", delegable: false }],
    };
    expect(
      executeFlow(viewerOnly, flow, "vic", { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" }, at),
    ).toMatchObject({ ok: false });
  });
});

describe("Adding Work Items", () => {
  const finished = run(
    flow,
    { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-done" },
    { kind: "moveWorkItem", workItemId: "ct-1", columnId: "ct-done" },
  );
  const addMri2 = { kind: "addWorkItem", workItemId: "mri-2", columnId: "mri-todo", parentId: "triage" } as const;

  test("adding a child to a Done parent Reopens it", () => {
    expect(stateOf(run(finished, addMri2), "triage")).toBe("In Progress");
  });

  test("adding a child records the addition and the parent's Reopen", () => {
    expect(executeFlow(rights, finished, "alice", addMri2, at)).toMatchObject({
      ok: true,
      history: [
        { kind: "workItemAdded", workItemId: "mri-2", to: { columnId: "mri-todo", state: "Not Started" } },
        { kind: "workItemMoved", workItemId: "triage", derived: true, from: { state: "Done" }, to: { columnId: "discovery", state: "In Progress" } },
      ],
    });
  });

  test("a parent must be at the Level directly above", () => {
    expect(
      executeFlow(rights, flow, "alice", { kind: "addWorkItem", workItemId: "x", columnId: "mri-todo", parentId: "mri-1" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/Level directly above/) });
  });

  test("a parent must use the same Level Scheme", () => {
    // Hospital IT defines its own Level Scheme, so its Tasks cannot roll up into Root's Initiatives.
    const withHospitalIt: Flow = {
      ...flow,
      levelSchemes: [...flow.levelSchemes, { id: "it-scheme", organizationId: "it", levels: ["epic", "task"] }],
      boards: [
        ...flow.boards,
        { id: "it-board", organizationId: "it", levelId: "task", columns: [{ id: "it-todo", state: "Not Started" }] },
      ],
    };
    const withItOrganization: Rights = { ...rights, organizations: [...rights.organizations, { id: "it", parentId: "root" }] };
    expect(
      executeFlow(withItOrganization, withHospitalIt, "alice", { kind: "addWorkItem", workItemId: "x", columnId: "it-todo", parentId: "triage" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/same Level Scheme/) });
  });
});

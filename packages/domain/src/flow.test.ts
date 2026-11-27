import { describe, expect, test } from "vitest";
import { columnOf, execute, parentOf, stateOf, type Command, type Flow, type FlowCommand, type Rights } from "./index.ts";

/** Executes a command against these Rights and this Flow. */
const executeWith = (rights: Rights, flow: Flow, actor: string, command: Command, when: Date) =>
  execute({ rights, flow }, actor, command, when);

// Root (Level Scheme: Initiative → Story)
// ├── Imaging  — Programme Board (Initiatives)
// ├── MRI      — MRI Board (Stories)
// └── CT       — CT Board (Stories)
const rights: Rights = {
  organizations: [
    { id: "root", parentId: null, name: "root" },
    { id: "imaging", parentId: "root", name: "imaging" },
    { id: "mri", parentId: "root", name: "mri" },
    { id: "ct", parentId: "root", name: "ct" },
  ],
  grants: [{ id: "g-alice", memberId: "alice", organizationId: "root", role: "Contributor", delegable: false }],
  systemAdministrators: [],
  accounts: [],
};

const flow: Flow = { dependencies: [],
  levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
  boards: [
    {
      id: "programme",
      organizationId: "imaging",
      name: "Board",
      levelId: "initiative",
      columns: [
        { id: "backlog", name: "backlog", state: "Not Started" },
        { id: "discovery", name: "discovery", state: "In Progress" },
        { id: "delivery", name: "delivery", state: "In Progress" },
        { id: "shipped", name: "shipped", state: "Done" },
      ],
    },
    {
      id: "mri-board",
      organizationId: "mri",
      name: "Board",
      levelId: "story",
      columns: [
        { id: "mri-todo", name: "mri-todo", state: "Not Started" },
        { id: "mri-doing", name: "mri-doing", state: "In Progress" },
        { id: "mri-done", name: "mri-done", state: "Done" },
      ],
    },
    {
      id: "ct-board",
      organizationId: "ct",
      name: "Board",
      levelId: "story",
      columns: [
        { id: "ct-todo", name: "ct-todo", state: "Not Started" },
        { id: "ct-doing", name: "ct-doing", state: "In Progress" },
        { id: "ct-done", name: "ct-done", state: "Done" },
      ],
    },
  ],
  workItems: [
    { id: "triage", boardId: "programme", columnId: "backlog", parentId: null, archived: false, rank: "b", title: "Work", description: "", owners: [] },
    { id: "mri-1", boardId: "mri-board", columnId: "mri-todo", parentId: "triage", archived: false, rank: "c", title: "Work", description: "", owners: [] },
    { id: "ct-1", boardId: "ct-board", columnId: "ct-todo", parentId: "triage", archived: false, rank: "d", title: "Work", description: "", owners: [] },
  ],
};

const at = new Date("2026-12-01T09:00:00Z");

/** Runs commands as Alice in order, failing the test if any is refused. */
function run(start: Flow, ...commands: FlowCommand[]): Flow {
  return commands.reduce((current, command) => {
    const result = executeWith(rights, current, "alice", command, at);
    if (!result.ok) throw new Error(`Refused ${command.kind}: ${result.reason}`);
    return result.snapshot.flow;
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
    const result = executeWith(rights, flow, "alice", { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" }, at);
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
    const result = executeWith(rights, started, "alice", { kind: "moveWorkItem", workItemId: "ct-1", columnId: "ct-doing" }, at);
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
      executeWith(rights, started, "alice", { kind: "moveWorkItem", workItemId: "triage", columnId: "shipped" }, at),
    ).toMatchObject({ ok: false });
  });

  test("a Work Item cannot be moved into a Column of another Board", () => {
    expect(
      executeWith(rights, flow, "alice", { kind: "moveWorkItem", workItemId: "mri-1", columnId: "ct-doing" }, at),
    ).toMatchObject({ ok: false });
  });

  test("moving a Work Item requires Contributor on its Board's Organization", () => {
    const viewerOnly: Rights = {
      ...rights,
      grants: [{ id: "g-vic", memberId: "vic", organizationId: "root", role: "Viewer", delegable: false }],
    };
    expect(
      executeWith(viewerOnly, flow, "vic", { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" }, at),
    ).toMatchObject({ ok: false });
  });
});

describe("Adding Work Items", () => {
  const finished = run(
    flow,
    { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-done" },
    { kind: "moveWorkItem", workItemId: "ct-1", columnId: "ct-done" },
  );
  const addMri2 = { kind: "addWorkItem", title: "Work", workItemId: "mri-2", columnId: "mri-todo", parentId: "triage" } as const;

  test("adding a child to a Done parent Reopens it", () => {
    expect(stateOf(run(finished, addMri2), "triage")).toBe("In Progress");
  });

  test("adding a child records the addition and the parent's Reopen", () => {
    expect(executeWith(rights, finished, "alice", addMri2, at)).toMatchObject({
      ok: true,
      history: [
        { kind: "workItemAdded", workItemId: "mri-2", to: { columnId: "mri-todo", state: "Not Started" } },
        { kind: "workItemMoved", workItemId: "triage", derived: true, from: { state: "Done" }, to: { columnId: "discovery", state: "In Progress" } },
      ],
    });
  });

  test("a parent must be at the Level directly above", () => {
    expect(
      executeWith(rights, flow, "alice", { kind: "addWorkItem", title: "Work", workItemId: "x", columnId: "mri-todo", parentId: "mri-1" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/Level directly above/) });
  });

  test("a parent must use the same Level Scheme", () => {
    // Hospital IT defines its own Level Scheme, so its Tasks cannot roll up into Root's Initiatives.
    const withHospitalIt: Flow = {
      ...flow,
      levelSchemes: [...flow.levelSchemes, { id: "it-scheme", organizationId: "it", levels: [{ id: "epic", name: "epic" }, { id: "task", name: "task" }] }],
      boards: [
        ...flow.boards,
        { id: "it-board", organizationId: "it", name: "Board", levelId: "task", columns: [{ id: "it-todo", name: "it-todo", state: "Not Started" }] },
      ],
    };
    const withItOrganization: Rights = { ...rights, organizations: [...rights.organizations, { id: "it", parentId: "root", name: "it" }] };
    expect(
      executeWith(withItOrganization, withHospitalIt, "alice", { kind: "addWorkItem", title: "Work", workItemId: "x", columnId: "it-todo", parentId: "triage" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/same Level Scheme/) });
  });
});

describe("Re-parenting Work Items", () => {
  // MRI's Story is Done and CT's has not started, so Triage is In Progress.
  const start: Flow = run(
    {
      ...flow,
      workItems: [
        ...flow.workItems,
        { id: "reporting", boardId: "programme", columnId: "backlog", parentId: null, archived: false, rank: "e", title: "Work", description: "", owners: [] },
      ],
    },
    { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-done" },
  );
  const moveToReporting = { kind: "reparentWorkItem", workItemId: "mri-1", parentId: "reporting" } as const;

  test("the new parent's derived State takes the re-parented child into account", () => {
    expect(stateOf(run(start, moveToReporting), "reporting")).toBe("Done");
  });

  test("the old parent's derived State no longer counts the re-parented child", () => {
    expect(stateOf(run(start, moveToReporting), "triage")).toBe("Not Started");
  });

  test("re-parenting is recorded in History along with both parents' derived moves", () => {
    expect(executeWith(rights, start, "alice", moveToReporting, at)).toMatchObject({
      ok: true,
      history: [
        { kind: "workItemReparented", workItemId: "mri-1", from: "triage", to: "reporting" },
        { kind: "workItemMoved", workItemId: "triage", derived: true, to: { state: "Not Started" } },
        { kind: "workItemMoved", workItemId: "reporting", derived: true, to: { state: "Done" } },
      ],
    });
  });

  test("a new parent must be at the Level directly above", () => {
    expect(
      executeWith(rights, start, "alice", { kind: "reparentWorkItem", workItemId: "mri-1", parentId: "ct-1" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/Level directly above/) });
  });
});

describe("Archiving Work Items", () => {
  const archive = (workItemId: string) => ({ kind: "archiveWorkItem", workItemId }) as const;
  const mriDone = run(flow, { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-done" });

  test("a parent ignores Archived children when deriving its State", () => {
    expect(stateOf(run(mriDone, archive("ct-1")), "triage")).toBe("Done");
  });

  test("a parent whose children are all Archived can be moved by hand again", () => {
    const allArchived = run(flow, archive("mri-1"), archive("ct-1"));
    expect(executeWith(rights, allArchived, "alice", { kind: "moveWorkItem", workItemId: "triage", columnId: "shipped" }, at)).toMatchObject({ ok: true });
  });

  test("archiving a parent detaches its children rather than archiving them", () => {
    expect(parentOf(run(flow, archive("triage")), "mri-1")).toBeNull();
  });

  test("an Archived Work Item cannot be moved", () => {
    expect(
      executeWith(rights, run(flow, archive("mri-1")), "alice", { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" }, at),
    ).toMatchObject({ ok: false });
  });

  test("an Archived Work Item cannot become a parent", () => {
    expect(
      executeWith(rights, run(flow, archive("triage")), "alice", { kind: "reparentWorkItem", workItemId: "mri-1", parentId: "triage" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/Archived/) });
  });

  test("archiving is recorded in History", () => {
    expect(executeWith(rights, mriDone, "alice", archive("ct-1"), at)).toMatchObject({
      ok: true,
      history: [
        { kind: "workItemArchived", workItemId: "ct-1" },
        { kind: "workItemMoved", workItemId: "triage", derived: true, to: { state: "Done" } },
      ],
    });
  });
});

describe("Moving Work Items between Boards", () => {
  const started = run(flow, { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" });
  const handToCt = { kind: "moveWorkItemToBoard", workItemId: "mri-1", boardId: "ct-board" } as const;

  test("a Work Item handed to another Board lands in that Board's first Column for its State", () => {
    expect(columnOf(run(started, handToCt), "mri-1")).toBe("ct-doing");
  });

  test("the hand-over is recorded as a move, so Cycle Time carries across", () => {
    expect(executeWith(rights, started, "alice", handToCt, at)).toMatchObject({
      ok: true,
      history: [
        { kind: "workItemMoved", workItemId: "mri-1", derived: false, from: { columnId: "mri-doing" }, to: { columnId: "ct-doing", state: "In Progress" } },
      ],
    });
  });

  test("a Work Item cannot be moved to a Board at a different Level", () => {
    expect(
      executeWith(rights, started, "alice", { kind: "moveWorkItemToBoard", workItemId: "mri-1", boardId: "programme" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/Level/) });
  });

  test("moving between Boards requires Contributor on both Boards' Organizations", () => {
    const mriOnly: Rights = {
      ...rights,
      grants: [{ id: "g-bob", memberId: "bob", organizationId: "mri", role: "Contributor", delegable: false }],
    };
    expect(executeWith(mriOnly, started, "bob", handToCt, at)).toMatchObject({ ok: false });
  });
});

describe("Deeper hierarchies", () => {
  test("a move rolls up through every ancestor, not just the parent", () => {
    // Portfolio → Initiative → Story, with the Portfolio Board owned by Root.
    const threeLevels: Flow = {
      ...flow,
      levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "portfolio", name: "portfolio" }, { id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
      boards: [
        ...flow.boards,
        {
          id: "portfolio-board",
          organizationId: "root",
          name: "Board",
          levelId: "portfolio",
          columns: [
            { id: "p-funnel", name: "p-funnel", state: "Not Started" },
            { id: "p-active", name: "p-active", state: "In Progress" },
            { id: "p-done", name: "p-done", state: "Done" },
          ],
        },
      ],
      workItems: [
        { id: "imaging-strategy", boardId: "portfolio-board", columnId: "p-funnel", parentId: null, archived: false, rank: "f", title: "Work", description: "", owners: [] },
        ...flow.workItems.map((w) => (w.id === "triage" ? { ...w, parentId: "imaging-strategy" } : w)),
      ],
    };
    const after = run(threeLevels, { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-doing" });
    expect(stateOf(after, "imaging-strategy")).toBe("In Progress");
  });
});

describe("Linking across Organizations", () => {
  const mriContributor = (extra: Rights["grants"] = []): Rights => ({
    ...rights,
    grants: [{ id: "g-bob", memberId: "bob", organizationId: "mri", role: "Contributor", delegable: false }, ...extra],
  });
  const addUnderTriage = { kind: "addWorkItem", title: "Work", workItemId: "mri-2", columnId: "mri-todo", parentId: "triage" } as const;

  test("giving a Work Item a parent requires at least Viewer on the parent's Organization", () => {
    expect(executeWith(mriContributor(), flow, "bob", addUnderTriage, at)).toMatchObject({ ok: false });
  });

  test("a Contributor who can see the parent's Organization can link to it", () => {
    const canSeeImaging = mriContributor([{ id: "g-bob-view", memberId: "bob", organizationId: "imaging", role: "Viewer", delegable: false }]);
    expect(executeWith(canSeeImaging, flow, "bob", addUnderTriage, at)).toMatchObject({ ok: true });
  });

  test("re-parenting also requires at least Viewer on the new parent's Organization", () => {
    const detached = run(flow, { kind: "reparentWorkItem", workItemId: "mri-1", parentId: null });
    expect(
      executeWith(mriContributor(), detached, "bob", { kind: "reparentWorkItem", workItemId: "mri-1", parentId: "triage" }, at),
    ).toMatchObject({ ok: false });
  });
});

describe("Boards missing a Column for a State", () => {
  test("a change is refused if a parent's derived State would have no Column on its Board", () => {
    // Until Board configuration enforces a Column per State, a Board without a Done Column must not be silently left wrong.
    const noDoneColumn: Flow = {
      ...flow,
      boards: flow.boards.map((b) => (b.id === "programme" ? { ...b, columns: b.columns.filter((c) => c.state !== "Done") } : b)),
    };
    const mriDone = run(noDoneColumn, { kind: "moveWorkItem", workItemId: "mri-1", columnId: "mri-done" });
    expect(
      executeWith(rights, mriDone, "alice", { kind: "moveWorkItem", workItemId: "ct-1", columnId: "ct-done" }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/no Column for Done/) });
  });
});

describe("Moving Organizations with linked Work Items", () => {
  // Hospital IT defines its own Level Scheme; Imaging inherits Root's.
  const withHospitalIt: Rights = {
    ...rights,
    organizations: [...rights.organizations, { id: "hospital-it", parentId: "root", name: "hospital-it" }],
    systemAdministrators: ["sam"],
    accounts: [],
  };
  const flowWithItScheme: Flow = {
    ...flow,
    levelSchemes: [...flow.levelSchemes, { id: "it-scheme", organizationId: "hospital-it", levels: [{ id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
  };
  const moveMriTo = (newParentId: string) => ({ kind: "moveOrganization", organizationId: "mri", newParentId }) as const;

  test("a move that would change the Level Scheme of Work Items linked outside the moved Organization is refused", () => {
    expect(executeWith(withHospitalIt, flowWithItScheme, "sam", moveMriTo("hospital-it"), at)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Level Scheme/),
    });
  });

  test("a move that keeps the same Level Scheme is allowed even with links outside", () => {
    expect(executeWith(withHospitalIt, flowWithItScheme, "sam", moveMriTo("imaging"), at)).toMatchObject({ ok: true });
  });

  test("a move that changes the Level Scheme is allowed once nothing links outside", () => {
    const detached = execute({ rights: withHospitalIt, flow: flowWithItScheme }, "sam", { kind: "reparentWorkItem", workItemId: "mri-1", parentId: null }, at);
    if (!detached.ok) throw new Error(detached.reason);
    expect(execute(detached.snapshot, "sam", moveMriTo("hospital-it"), at)).toMatchObject({ ok: true });
  });
});

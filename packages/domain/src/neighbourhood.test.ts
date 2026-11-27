import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { SYSTEM, execute, neighbourhood, type Command, type Flow, type Outcome, type Snapshot, type State } from "./index.ts";

// A fixed enterprise for random scenarios:
// root (Level Scheme L1 → L2 → L3)
// ├── a ── a1
// ├── b
// └── c (its own Level Scheme M1 → M2)
const ORGANIZATIONS = [
  { id: "root", parentId: null },
  { id: "a", parentId: "root" },
  { id: "a1", parentId: "a" },
  { id: "b", parentId: "root" },
  { id: "c", parentId: "root" },
];
const LEVELS: Record<string, string[]> = { root: ["L1", "L2", "L3"], c: ["M1", "M2"] };
const BOARD_SPECS = [
  { id: "a-L1", org: "a", level: "L1" },
  { id: "a-L2", org: "a", level: "L2" },
  { id: "a1-L3", org: "a1", level: "L3" },
  { id: "b-L2", org: "b", level: "L2" },
  { id: "b-L3", org: "b", level: "L3" },
  { id: "c-M1", org: "c", level: "M1" },
  { id: "c-M2", org: "c", level: "M2" },
];
const COLUMN_SPECS: { suffix: string; state: State }[] = [
  { suffix: "todo", state: "Not Started" },
  { suffix: "doing", state: "In Progress" },
  { suffix: "review", state: "In Progress" },
  { suffix: "done", state: "Done" },
];
const COLUMNS = BOARD_SPECS.flatMap((b) => COLUMN_SPECS.map((c) => `${b.id}-${c.suffix}`));
const ORGANIZATION_IDS = [...ORGANIZATIONS.map((o) => o.id), "new-org"];
const MEMBERS = ["sam", "alice", "bob", "carol", SYSTEM];
const WORK_ITEMS = Array.from({ length: 12 }, (_, i) => `w${i}`);
const DEPENDENCIES = ["d0", "d1", "d2", "d3"];
const ROLES = ["Viewer", "Contributor", "Board Manager", "Organization Administrator"] as const;
const at = new Date("2026-12-01T09:00:00Z");

const base: Snapshot = {
  rights: {
    organizations: ORGANIZATIONS,
    grants: [
      { id: "g-alice", memberId: "alice", organizationId: "a", role: "Board Manager", delegable: true },
      { id: "g-bob", memberId: "bob", organizationId: "root", role: "Contributor", delegable: false },
      { id: "g-carol", memberId: "carol", organizationId: "b", role: "Viewer", delegable: false },
    ],
    systemAdministrators: ["sam"],
  },
  flow: {
    levelSchemes: Object.entries(LEVELS).map(([organizationId, levels]) => ({ id: `scheme-${organizationId}`, organizationId, levels })),
    boards: BOARD_SPECS.map((b) => ({
      id: b.id,
      name: b.id,
      organizationId: b.org,
      levelId: b.level,
      columns: COLUMN_SPECS.map((c) => ({ id: `${b.id}-${c.suffix}`, name: c.suffix, state: c.state })),
    })),
    workItems: [],
    dependencies: [],
  },
};

const pick = <T,>(values: readonly T[]) => fc.constantFrom(...values);
const workItem = pick(WORK_ITEMS);
const column = pick(COLUMNS);
const board = pick(BOARD_SPECS.map((b) => b.id));

/** Any command, valid or not, over the fixed enterprise's identities. */
const command: fc.Arbitrary<Command> = fc.oneof(
  fc.record({ kind: fc.constant("addWorkItem" as const), workItemId: workItem, columnId: column, parentId: fc.option(workItem), title: fc.constant("t") }),
  fc.record({ kind: fc.constant("addWorkItem" as const), workItemId: workItem, columnId: column, parentId: fc.option(workItem), title: fc.constant("t") }),
  fc.record({ kind: fc.constant("moveWorkItem" as const), workItemId: workItem, columnId: column }),
  fc.record({ kind: fc.constant("moveWorkItem" as const), workItemId: workItem, columnId: column, beforeWorkItemId: workItem }),
  fc.record({ kind: fc.constant("reparentWorkItem" as const), workItemId: workItem, parentId: fc.option(workItem) }),
  fc.record({ kind: fc.constant("archiveWorkItem" as const), workItemId: workItem }),
  fc.record({ kind: fc.constant("moveWorkItemToBoard" as const), workItemId: workItem, boardId: board }),
  fc.record({ kind: fc.constant("reorderWorkItem" as const), workItemId: workItem, beforeWorkItemId: fc.option(workItem) }),
  fc.record({ kind: fc.constant("editWorkItem" as const), workItemId: workItem, title: fc.constantFrom("x", " ") }),
  fc.record({ kind: fc.constantFrom("addOwner" as const, "removeOwner" as const), workItemId: workItem, memberId: pick(MEMBERS) }),
  fc.record({ kind: fc.constant("addDependency" as const), dependencyId: pick(DEPENDENCIES), dependentId: workItem, dependsOnId: workItem }),
  fc.record({ kind: fc.constant("removeDependency" as const), dependencyId: pick(DEPENDENCIES) }),
  fc.record({ kind: fc.constant("setWipLimit" as const), boardId: board, limit: fc.option(fc.integer({ min: 0, max: 3 })) }),
  fc.record({ kind: fc.constant("setWipLimit" as const), boardId: board, columnId: column, limit: fc.option(fc.integer({ min: 0, max: 3 })) }),
  fc.record({
    kind: fc.constant("addColumn" as const),
    boardId: board,
    column: fc.record({ id: fc.constantFrom("extra-1", "extra-2", COLUMNS[0]!), name: fc.constant("x"), state: pick(COLUMN_SPECS.map((c) => c.state)) }),
    position: fc.integer({ min: 0, max: 5 }),
  }),
  fc.record({ kind: fc.constant("renameColumn" as const), columnId: column, name: fc.constant("renamed") }),
  board.chain((boardId) =>
    fc.record({
      kind: fc.constant("reorderColumns" as const),
      boardId: fc.constant(boardId),
      columnIds: fc.shuffledSubarray(COLUMN_SPECS.map((c) => `${boardId}-${c.suffix}`), { minLength: 3 }),
    }),
  ),
  fc.record({ kind: fc.constant("remapColumn" as const), columnId: column, state: pick(COLUMN_SPECS.map((c) => c.state)) }),
  fc.record({ kind: fc.constant("removeColumn" as const), columnId: column, destinationColumnId: column }),
  fc.record({
    kind: fc.constant("createBoard" as const),
    boardId: fc.constantFrom("new-board", "a-L1"),
    name: fc.constant("n"),
    organizationId: pick(ORGANIZATION_IDS),
    levelId: fc.constantFrom("L1", "L2", "L3", "M1"),
    columns: fc.constant(COLUMN_SPECS.map((c) => ({ id: `new-${c.suffix}`, name: c.suffix, state: c.state }))),
  }),
  fc.record({
    kind: fc.constant("grant" as const),
    grantId: fc.constantFrom("g-new", "g-alice"),
    memberId: pick(MEMBERS),
    organizationId: pick(ORGANIZATION_IDS),
    role: pick(ROLES),
    delegable: fc.boolean(),
  }),
  fc.record({ kind: fc.constant("revoke" as const), grantId: fc.constantFrom("g-alice", "g-bob", "g-carol", "g-new") }),
  fc.record({ kind: fc.constant("createOrganization" as const), organizationId: pick(ORGANIZATION_IDS), parentId: pick(ORGANIZATION_IDS) }),
  fc.record({ kind: fc.constant("moveOrganization" as const), organizationId: pick(ORGANIZATION_IDS), newParentId: pick(ORGANIZATION_IDS) }),
  fc.record({ kind: fc.constant("offboardMember" as const), memberId: pick(MEMBERS), trigger: fc.constant("test") }),
);

const levelOfBoard = (boardId: string) => {
  const spec = BOARD_SPECS.find((b) => b.id === boardId)!;
  const scheme = spec.org === "c" ? LEVELS.c! : LEVELS.root!;
  return { scheme, index: scheme.indexOf(spec.level) };
};

/** Runs commands as a System Administrator, skipping any that are refused. */
const apply = (start: Snapshot, commands: Command[]) =>
  commands.reduce((current, c) => {
    const result = execute(current, "sam", c, at);
    return result.ok ? result.snapshot : current;
  }, start);

/**
 * A random but valid and well-populated Snapshot: Work Items spread over Boards and Columns, parented
 * across Levels where possible, then linked by Dependencies, limited by WIP Limits, owned, and finally
 * churned by arbitrary commands.
 */
const snapshot: fc.Arbitrary<Snapshot> = fc
  .record({
    items: fc.array(fc.record({ board: fc.nat(), parent: fc.nat(), column: fc.nat() }), { minLength: 6, maxLength: 12 }),
    links: fc.array(fc.record({ from: fc.nat(), to: fc.nat() }), { maxLength: 4 }),
    limits: fc.array(fc.record({ column: column, limit: fc.integer({ min: 0, max: 2 }) }), { maxLength: 3 }),
    owners: fc.array(fc.record({ item: fc.nat(), member: pick(["alice", "bob", "carol"]) }), { maxLength: 4 }),
    churn: fc.array(command, { maxLength: 15 }),
  })
  .map(({ items, links, limits, owners, churn }) => {
    let s = base;
    items.forEach((seed, i) => {
      const boardId = BOARD_SPECS[seed.board % BOARD_SPECS.length]!.id;
      const { scheme, index } = levelOfBoard(boardId);
      const parents = s.flow.workItems.filter((w) => {
        const l = levelOfBoard(w.boardId);
        return l.scheme === scheme && l.index === index - 1;
      });
      const parentId = parents.length > 0 && seed.parent % 3 !== 0 ? parents[seed.parent % parents.length]!.id : null;
      s = apply(s, [
        { kind: "addWorkItem", workItemId: WORK_ITEMS[i]!, columnId: `${boardId}-todo`, parentId, title: "t" },
        // Spread work across Columns, leaves first so parents take derived States.
        { kind: "moveWorkItem", workItemId: WORK_ITEMS[i]!, columnId: `${boardId}-${COLUMN_SPECS[seed.column % COLUMN_SPECS.length]!.suffix}` },
      ]);
    });
    const ids = s.flow.workItems.map((w) => w.id);
    s = apply(s, [
      ...links.map((l, i): Command => ({
        kind: "addDependency",
        dependencyId: DEPENDENCIES[i]!,
        dependentId: ids[l.from % ids.length]!,
        dependsOnId: ids[l.to % ids.length]!,
      })),
      ...limits.map((l): Command => ({ kind: "setWipLimit", boardId: l.column.replace(/-[a-z]+$/, ""), columnId: l.column, limit: l.limit })),
      ...owners.map((o): Command => ({ kind: "addOwner", workItemId: ids[o.item % ids.length]!, memberId: o.member })),
      ...churn,
    ]);
    return s;
  });

/** The parts of `flow` whose identities appear in `among`. */
function restrict(flow: Flow, among: Flow) {
  const has = <T extends { id: string }>(xs: T[]) => new Set(xs.map((x) => x.id));
  const [boards, workItems, dependencies] = [has(among.boards), has(among.workItems), has(among.dependencies)];
  return {
    boards: flow.boards.filter((b) => boards.has(b.id)),
    workItems: flow.workItems.filter((w) => workItems.has(w.id)),
    dependencies: flow.dependencies.filter((d) => dependencies.has(d.id)),
  };
}

function expectSameOutcome(full: Outcome, partial: Outcome, partialBefore: Snapshot) {
  if (!full.ok || !partial.ok) {
    expect(partial).toEqual(full);
    return;
  }
  expect(partial.history).toEqual(full.history);
  expect(partial.snapshot.rights).toEqual(full.snapshot.rights);
  // Everything the partial Snapshot knew about, before or after, must end up exactly as in the full one.
  const known: Flow = {
    ...partial.snapshot.flow,
    boards: [...partialBefore.flow.boards, ...partial.snapshot.flow.boards],
    workItems: [...partialBefore.flow.workItems, ...partial.snapshot.flow.workItems],
    dependencies: [...partialBefore.flow.dependencies, ...partial.snapshot.flow.dependencies],
  };
  expect(restrict(partial.snapshot.flow, known)).toEqual(restrict(full.snapshot.flow, known));
}

describe("neighbourhood", () => {
  test("a command decides the same on its neighbourhood as on the whole Snapshot", () => {
    fc.assert(
      fc.property(snapshot, command, fc.constantFrom("sam", "sam", "bob", "bob", ...MEMBERS), (whole, c, actor) => {
        const partial = neighbourhood(whole, c);
        expectSameOutcome(execute(whole, actor, c, at), execute(partial, actor, c, at), partial);
      }),
      { numRuns: 3000 },
    );
  });

  test("moving a Work Item does not load unrelated Boards' Work Items", () => {
    const whole = [
      { kind: "addWorkItem", workItemId: "w0", columnId: "b-L3-todo", parentId: null, title: "t" },
      { kind: "addWorkItem", workItemId: "w1", columnId: "a1-L3-todo", parentId: null, title: "t" },
    ].reduce((s, c) => {
      const r = execute(s, "sam", c as Command, at);
      return r.ok ? r.snapshot : s;
    }, base);
    const partial = neighbourhood(whole, { kind: "moveWorkItem", workItemId: "w0", columnId: "b-L3-doing" });
    expect(partial.flow.workItems.map((w) => w.id)).toEqual(["w0"]);
  });

  test("changing Grants loads no Work Items at all", () => {
    const whole = execute(base, "sam", { kind: "addWorkItem", workItemId: "w0", columnId: "b-L3-todo", parentId: null, title: "t" }, at);
    if (!whole.ok) throw new Error(whole.reason);
    const partial = neighbourhood(whole.snapshot, { kind: "revoke", grantId: "g-bob" });
    expect(partial.flow.workItems).toEqual([]);
  });
});

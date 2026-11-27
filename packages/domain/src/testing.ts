/**
 * Random but valid enterprises for property-based tests, shared with the server's tests.
 * Exported at `@kantban/domain/testing`; never used by production code.
 */
import fc from "fast-check";
import { SYSTEM, execute, type Command, type Snapshot, type State } from "./index.ts";

// A fixed enterprise for random scenarios:
// root (Level Scheme L1 → L2 → L3)
// ├── a ── a1
// ├── b
// └── c (its own Level Scheme M1 → M2)
export const ORGANIZATIONS = [
  { id: "root", parentId: null, name: "root" },
  { id: "a", parentId: "root", name: "a" },
  { id: "a1", parentId: "a", name: "a1" },
  { id: "b", parentId: "root", name: "b" },
  { id: "c", parentId: "root", name: "c" },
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
export const MEMBERS = ["sam", "alice", "bob", "carol", SYSTEM];
const WORK_ITEMS = Array.from({ length: 12 }, (_, i) => `w${i}`);
const DEPENDENCIES = ["d0", "d1", "d2", "d3"];
const ROLES = ["Viewer", "Contributor", "Board Manager", "Organization Administrator"] as const;
export const at = new Date("2026-12-01T09:00:00Z");

export const base: Snapshot = {
  rights: {
    organizations: ORGANIZATIONS,
    grants: [
      { id: "g-alice", memberId: "alice", organizationId: "a", role: "Board Manager", delegable: true },
      { id: "g-bob", memberId: "bob", organizationId: "root", role: "Contributor", delegable: false },
      { id: "g-carol", memberId: "carol", organizationId: "b", role: "Viewer", delegable: false },
    ],
    systemAdministrators: ["sam"],
    accounts: [
      { memberId: "alice", username: "alice", disabled: false },
      { memberId: "sam", username: "sam", disabled: false },
    ],
  },
  flow: {
    levelSchemes: Object.entries(LEVELS).map(([organizationId, levels]) => ({
      id: `scheme-${organizationId}`,
      organizationId,
      levels: levels.map((id) => ({ id, name: id })),
    })),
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

export const pick = <T,>(values: readonly T[]) => fc.constantFrom(...values);
const workItem = pick(WORK_ITEMS);
const column = pick(COLUMNS);
const board = pick(BOARD_SPECS.map((b) => b.id));

/** Any command, valid or not, over the fixed enterprise's identities. */
export const command: fc.Arbitrary<Command> = fc.oneof(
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
  fc.record({
    kind: fc.constant("createOrganization" as const),
    organizationId: pick(ORGANIZATION_IDS),
    parentId: pick(ORGANIZATION_IDS),
    name: fc.constantFrom("New", " "),
  }),
  fc.record({ kind: fc.constant("renameOrganization" as const), organizationId: pick(ORGANIZATION_IDS), name: fc.constantFrom("Renamed", "") }),
  fc.record({
    kind: fc.constant("defineLevelScheme" as const),
    levelSchemeId: fc.constantFrom("scheme-new", "scheme-root"),
    organizationId: pick(ORGANIZATION_IDS),
    levels: fc.constantFrom<{ id: string; name: string }[]>([{ id: "N1", name: "New" }], [], [{ id: "L1", name: "Clash" }]),
  }),
  fc.record({ kind: fc.constant("renameLevel" as const), levelId: fc.constantFrom("L1", "M2", "nope"), name: fc.constantFrom("Renamed", " ") }),
  fc.record({
    kind: fc.constant("addLevel" as const),
    levelSchemeId: fc.constantFrom("scheme-root", "scheme-c", "nope"),
    level: fc.constantFrom({ id: "X1", name: "Extra" }, { id: "L2", name: "Clash" }),
    position: fc.constantFrom("top" as const, "bottom" as const),
  }),
  fc.record({ kind: fc.constant("moveOrganization" as const), organizationId: pick(ORGANIZATION_IDS), newParentId: pick(ORGANIZATION_IDS) }),
  fc.record({ kind: fc.constant("offboardMember" as const), memberId: pick(MEMBERS), trigger: fc.constant("test") }),
  fc.record({
    kind: fc.constant("createLocalAccount" as const),
    memberId: fc.constantFrom("m-new", "alice"),
    username: fc.constantFrom("newbie", "ALICE", "bad name"),
    grantId: fc.constantFrom("g-new", "g-bob"),
    organizationId: pick(ORGANIZATION_IDS),
    role: pick(ROLES),
    delegable: fc.boolean(),
  }),
  fc.record({ kind: fc.constant("resetLocalAccount" as const), memberId: pick([...MEMBERS, "m-new"]) }),
  fc.record({ kind: fc.constant("disableLocalAccount" as const), memberId: pick([...MEMBERS, "m-new"]) }),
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
export const snapshot: fc.Arbitrary<Snapshot> = fc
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


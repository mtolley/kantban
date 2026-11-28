import type { Board, Flow, HistoryEntry, Rights, Snapshot } from "@kantban/domain";
import { sql, type Kysely, type Transaction } from "kysely";
import type { Database } from "./schema.ts";

/** A connection or a transaction: everything here runs inside whichever it is given. */
export type Queryable = Kysely<Database> | Transaction<Database>;

type Organization = Rights["organizations"][number];
type Grant = Rights["grants"][number];
type LevelScheme = Flow["levelSchemes"][number];
type WorkItem = Flow["workItems"][number];
type Dependency = Flow["dependencies"][number];

/** An ltree label for an identity. ltree labels allow letters, digits, `_` and `-`. */
const label = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");

/** Each Organization's ltree path, from the Root Organization down. */
export function pathsOf(organizations: Organization[]): Map<string, string> {
  const parents = new Map(organizations.map((o) => [o.id, o.parentId]));
  const paths = new Map<string, string>();
  const pathOf = (id: string): string => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const parentId = parents.get(id) ?? null;
    const path = parentId === null ? label(id) : `${pathOf(parentId)}.${label(id)}`;
    paths.set(id, path);
    return path;
  };
  for (const o of organizations) pathOf(o.id);
  return paths;
}

export const rows = {
  organization: (o: Organization, path: string) => ({ id: o.id, parent_id: o.parentId, path, name: o.name }),
  grant: (g: Grant) => ({ id: g.id, member_id: g.memberId, organization_id: g.organizationId, role: g.role, delegable: g.delegable }),
  levelScheme: (l: LevelScheme) => ({ id: l.id, organization_id: l.organizationId, levels: JSON.stringify(l.levels) }),
  board: (b: Board) => ({ id: b.id, name: b.name, organization_id: b.organizationId, level_id: b.levelId, wip_limit: b.wipLimit ?? null }),
  columns: (b: Board) =>
    b.columns.map((c, position) => ({ id: c.id, board_id: b.id, position, name: c.name, state: c.state, wip_limit: c.wipLimit ?? null })),
  workItem: (w: WorkItem) => ({
    id: w.id,
    board_id: w.boardId,
    column_id: w.columnId,
    parent_id: w.parentId,
    archived: w.archived,
    rank: w.rank,
    title: w.title,
    description: w.description,
    owners: w.owners,
  }),
  dependency: (d: Dependency) => ({ id: d.id, dependent_id: d.dependentId, depends_on_id: d.dependsOnId }),
};

/** Writes a whole Snapshot into empty tables. */
export async function seedSnapshot(db: Queryable, { rights, flow }: Snapshot): Promise<void> {
  const paths = pathsOf(rights.organizations);
  const insert = async <T extends keyof Database>(table: T, values: unknown[]) => {
    // biome-ignore lint: rows are shaped by `rows` above
    if (values.length > 0) await db.insertInto(table).values(values as never).execute();
  };
  await insert("organizations", rights.organizations.map((o) => rows.organization(o, paths.get(o.id)!)));
  await insert("system_administrators", rights.systemAdministrators.map((member_id) => ({ member_id })));
  await insert("grants", rights.grants.map(rows.grant));
  await insert("local_accounts", rights.accounts.map((a) => ({ member_id: a.memberId, username: a.username, disabled: a.disabled })));
  await insert("level_schemes", flow.levelSchemes.map(rows.levelScheme));
  await insert("boards", flow.boards.map(rows.board));
  await insert("columns", flow.boards.flatMap(rows.columns));
  await insert("work_items", flow.workItems.map(rows.workItem));
  await insert("dependencies", flow.dependencies.map(rows.dependency));
}

/** All of the Rights, in canonical order. Rights are always loaded whole (ADR 0007). */
export async function readRights(db: Queryable): Promise<Rights> {
  const [organizations, grants, administrators, accounts] = await Promise.all([
    db.selectFrom("organizations").select(["id", "parent_id", "name"]).orderBy("id").execute(),
    db.selectFrom("grants").selectAll().orderBy("id").execute(),
    db.selectFrom("system_administrators").select("member_id").orderBy("member_id").execute(),
    db.selectFrom("local_accounts").select(["member_id", "username", "disabled"]).orderBy("member_id").execute(),
  ]);
  return {
    organizations: organizations.map((o) => ({ id: o.id, parentId: o.parent_id, name: o.name })),
    grants: grants.map((g) => ({
      id: g.id,
      memberId: g.member_id,
      organizationId: g.organization_id,
      role: g.role as Grant["role"],
      delegable: g.delegable,
    })),
    systemAdministrators: administrators.map((a) => a.member_id),
    accounts: accounts.map((a) => ({ memberId: a.member_id, username: a.username, disabled: a.disabled })),
  };
}

/** The given Boards, Work Items and Dependencies (all Level Schemes), in canonical order. */
export async function readFlow(
  db: Queryable,
  ids: { boards: string[] | "all"; workItems: string[] | "all"; dependencies: string[] | "all" },
): Promise<Flow> {
  const among = <Q extends { where: (...args: never[]) => Q }>(query: Q, column: string, selected: string[] | "all"): Q =>
    selected === "all" ? query : (query.where as (c: string, op: string, v: string[]) => Q)(column, "in", selected.length > 0 ? selected : [""]);
  const [schemes, boards, columns, workItems, dependencies] = await Promise.all([
    db.selectFrom("level_schemes").selectAll().orderBy("id").execute(),
    among(db.selectFrom("boards").selectAll(), "id", ids.boards).orderBy("id").execute(),
    among(db.selectFrom("columns").selectAll(), "board_id", ids.boards).orderBy("board_id").orderBy("position").execute(),
    among(db.selectFrom("work_items").selectAll(), "id", ids.workItems).orderBy("id").execute(),
    among(db.selectFrom("dependencies").selectAll(), "id", ids.dependencies).orderBy("id").execute(),
  ]);
  const optional = <K extends string>(key: K, value: number | null) => (value === null ? {} : ({ [key]: value } as Record<K, number>));
  return {
    levelSchemes: schemes.map((l) => ({ id: l.id, organizationId: l.organization_id, levels: l.levels })),
    boards: boards.map((b) => ({
      id: b.id,
      name: b.name,
      organizationId: b.organization_id,
      levelId: b.level_id,
      ...optional("wipLimit", b.wip_limit),
      columns: columns
        .filter((c) => c.board_id === b.id)
        .map((c) => ({ id: c.id, name: c.name, state: c.state as Board["columns"][number]["state"], ...optional("wipLimit", c.wip_limit) })),
    })),
    workItems: workItems.map((w) => ({
      id: w.id,
      boardId: w.board_id,
      columnId: w.column_id,
      parentId: w.parent_id,
      archived: w.archived,
      rank: w.rank,
      title: w.title,
      description: w.description,
      owners: w.owners,
    })),
    dependencies: dependencies.map((d) => ({ id: d.id, dependentId: d.dependent_id, dependsOnId: d.depends_on_id })),
  };
}

/** The whole Snapshot. For tests and tools only: production code loads neighbourhoods. */
export async function readSnapshot(db: Queryable): Promise<Snapshot> {
  const [rights, flow] = await Promise.all([readRights(db), readFlow(db, { boards: "all", workItems: "all", dependencies: "all" })]);
  return { rights, flow };
}

/** Writes what changed between a loaded neighbourhood and the domain's result for it; untouched rows are left alone. */
export async function writeChanges(db: Queryable, before: Snapshot, after: Snapshot): Promise<void> {
  const sync = async <T extends keyof Database>(
    table: T,
    old: { id: string }[],
    next: { id: string }[],
    toRow: (x: never) => Record<string, unknown>,
  ) => {
    const oldById = new Map(old.map((x) => [x.id, JSON.stringify(toRow(x as never))]));
    const changed = next.filter((x) => oldById.get(x.id) !== JSON.stringify(toRow(x as never)));
    const removed = old.filter((x) => !next.some((n) => n.id === x.id)).map((x) => x.id);
    if (removed.length > 0) await sql`DELETE FROM ${sql.table(table)} WHERE id = ANY(${removed})`.execute(db);
    for (const x of changed) {
      const row = toRow(x as never);
      await db
        .insertInto(table)
        .values(row as never)
        .onConflict((oc) => oc.column("id" as never).doUpdateSet(row as never))
        .execute();
    }
  };

  const [pathsBefore, pathsAfter] = [pathsOf(before.rights.organizations), pathsOf(after.rights.organizations)];
  const organization = (paths: Map<string, string>) => (o: Organization) => rows.organization(o, paths.get(o.id)!);
  // A moved Organization changes the path of its whole subtree, so compare with each side's own paths.
  const oldOrganizations = before.rights.organizations.map((o) => ({ ...o, path: pathsBefore.get(o.id)! }));
  const newOrganizations = after.rights.organizations.map((o) => ({ ...o, path: pathsAfter.get(o.id)! }));
  await sync("organizations", oldOrganizations, newOrganizations, ((o: Organization & { path: string }) =>
    organization(new Map([[o.id, o.path]]))(o)) as never);
  await sync("grants", before.rights.grants, after.rights.grants, rows.grant as never);
  const administrators = (s: Snapshot) => s.rights.systemAdministrators.map((id) => ({ id }));
  const removedAdministrators = administrators(before).filter((a) => !after.rights.systemAdministrators.includes(a.id));
  const addedAdministrators = administrators(after).filter((a) => !before.rights.systemAdministrators.includes(a.id));
  for (const a of removedAdministrators) await db.deleteFrom("system_administrators").where("member_id", "=", a.id).execute();
  for (const a of addedAdministrators) await db.insertInto("system_administrators").values({ member_id: a.id }).execute();
  // Passwords and credential versions are the server's: only what the domain knows is written here.
  for (const a of after.rights.accounts) {
    const was = before.rights.accounts.find((b) => b.memberId === a.memberId);
    if (was === undefined) {
      await db.insertInto("local_accounts").values({ member_id: a.memberId, username: a.username, disabled: a.disabled }).execute();
    } else if (was.username !== a.username || was.disabled !== a.disabled) {
      await db.updateTable("local_accounts").set({ username: a.username, disabled: a.disabled }).where("member_id", "=", a.memberId).execute();
    }
  }

  await sync("level_schemes", before.flow.levelSchemes, after.flow.levelSchemes, rows.levelScheme as never);
  await sync("boards", before.flow.boards, after.flow.boards, rows.board as never);
  const columnsOf = (s: Snapshot) => s.flow.boards.flatMap(rows.columns);
  await sync("columns", columnsOf(before), columnsOf(after), ((c: { id: string }) => c) as never);
  await sync("work_items", before.flow.workItems, after.flow.workItems, rows.workItem as never);
  await sync("dependencies", before.flow.dependencies, after.flow.dependencies, rows.dependency as never);
}

/**
 * Appends History, keeping the identities it concerns in indexed columns for audit and metrics queries.
 * Returns the position of the last entry appended, if any were.
 */
export async function appendHistory(db: Queryable, entries: (HistoryEntry | ServerHistoryEntry)[]): Promise<number | undefined> {
  if (entries.length === 0) return undefined;
  const field = (entry: HistoryEntry | ServerHistoryEntry, key: string): string | null => {
    const value = (entry as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  };
  const appended = await db
    .insertInto("history")
    .values(
      entries.map((entry) => ({
        at: entry.at,
        actor: entry.actor,
        kind: entry.kind,
        payload: JSON.stringify(entry),
        // A Dependency belongs to the History of the Work Item that depends.
        work_item_id: field(entry, "workItemId") ?? field(entry, "dependentId"),
        board_id: field(entry, "boardId") ?? movedTo(entry),
        organization_id: field(entry, "organizationId"),
      })),
    )
    .returning("id")
    .execute();
  return Math.max(...appended.map((row) => Number(row.id)));
}

/**
 * History of what the server itself manages and the domain never decides: Personal Access Tokens and how the
 * install signs people in. It is recorded in the same table, with the same stamp.
 */
export type ServerHistoryEntry = { at: Date; actor: string } & (
  | { kind: "personalAccessTokenCreated"; memberId: string; tokenId: string; name: string; expiresAt: string }
  | { kind: "personalAccessTokenRevoked"; memberId: string; tokenId: string }
  | { kind: "identityProviderSet"; issuer: string; clientId: string }
  | { kind: "loginModeChanged"; from: string; to: string }
  /** A Local Account's Member matched to an email at the identity provider by the one-time migration (ADR 0005). */
  | { kind: "memberMigratedToOidc"; memberId: string; username: string; email: string }
);

/** The Board a Work Item moved to or was added on, for History entries that record a Position. */
function movedTo(entry: HistoryEntry | ServerHistoryEntry): string | null {
  const to = (entry as { to?: unknown }).to;
  return typeof to === "object" && to !== null && "boardId" in to && typeof to.boardId === "string" ? to.boardId : null;
}

/** History as stored, oldest first. */
export async function readHistory(db: Queryable): Promise<HistoryEntry[]> {
  const stored = await db.selectFrom("history").select("payload").orderBy("id").execute();
  return stored.map(({ payload }) => reviveHistory(payload));
}

/** A History entry back from JSON: its `at` becomes a Date again. */
export function reviveHistory(json: unknown): HistoryEntry {
  const entry = json as HistoryEntry & { at: string | Date };
  return { ...entry, at: new Date(entry.at) } as HistoryEntry;
}

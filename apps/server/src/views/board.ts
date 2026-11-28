import { dependenciesOf, permits, stateOf, workItemMetrics, workItemsIn, type MemberId, type Rights, type State } from "@kantban/domain";
import { readRights, type Queryable } from "../db/store.ts";
import { loadAround } from "./around.ts";
import { memberNames, named } from "./members.ts";

export type Card = {
  id: string;
  title: string;
  description: string;
  state: State;
  owners: { id: string; name: string }[];
  /** How long it has been In Progress, or null if it has not started or is Done. */
  ageMs: number | null;
  /** How many times it has left Done. */
  reopens: number;
  /** Open Dependencies of this Work Item and its descendants: what it is waiting on. */
  openDependencies: number;
  /** Open Dependencies in which another Work Item is waiting on this one. */
  neededBy: number;
  /** A summary of its parent: anyone who sees a Work Item may see its ancestors' summaries. */
  parent: { id: string; title: string; state: State } | null;
};

export type BoardView = {
  id: string;
  name: string;
  organizationId: string;
  organizationName: string;
  levelId: string;
  levelName: string;
  wipLimit: number | null;
  /** How many of its Work Items are In Progress: what the Board's WIP Limit counts. */
  inProgress: number;
  columns: { id: string; name: string; state: State; wipLimit: number | null; workItems: Card[] }[];
};

/** Whether a Member can see a Board; a Board that does not exist cannot be seen. */
export async function canViewBoard(db: Queryable, boardId: string, member: MemberId): Promise<boolean> {
  return canView(db, await readRights(db), boardId, member);
}

async function canView(db: Queryable, rights: Rights, boardId: string, member: MemberId): Promise<boolean> {
  const board = await db.selectFrom("boards").select("organization_id").where("id", "=", boardId).executeTakeFirst();
  return board !== undefined && permits(rights, member, { kind: "view", organizationId: board.organization_id }).allowed;
}

/** The display name of a Level, wherever it is defined. */
export const levelName = (flow: { levelSchemes: { levels: { id: string; name: string }[] }[] }, levelId: string): string =>
  flow.levelSchemes.flatMap((s) => s.levels).find((l) => l.id === levelId)?.name ?? "";

/**
 * A Board as a Member sees it, or undefined if they cannot see it (or it does not exist). The rows come from
 * SQL; every rule (who may see it, queue order, States, age, which Dependencies are open) is the domain's.
 */
export async function loadBoardView(db: Queryable, boardId: string, member: MemberId, now: Date): Promise<BoardView | undefined> {
  if (!(await canViewBoard(db, boardId, member))) return undefined;
  const items = await db.selectFrom("work_items").select("id").where("board_id", "=", boardId).where("archived", "=", false).execute();
  const { snapshot, history } = await loadAround(db, items.map((w) => w.id), { boards: [boardId] });
  const { flow, rights } = snapshot;
  const byId = new Map(flow.workItems.map((w) => [w.id, w]));
  const names = await memberNames(db, items.flatMap((w) => byId.get(w.id)?.owners ?? []));

  const card = (id: string): Card => {
    const w = byId.get(id)!;
    const parent = w.parentId === null ? undefined : byId.get(w.parentId);
    const metrics = workItemMetrics(snapshot, history, id, now);
    return {
      id,
      title: w.title,
      description: w.description,
      state: stateOf(flow, id)!,
      owners: w.owners.map((o) => named(names, o)),
      ageMs: metrics.age ?? null,
      reopens: metrics.reopens ?? 0,
      openDependencies: metrics.openDependencies?.length ?? 0,
      neededBy: dependenciesOf(flow, id).neededBy.filter((d) => d.open).length,
      parent: parent === undefined ? null : { id: parent.id, title: parent.title, state: stateOf(flow, parent.id)! },
    };
  };
  const b = flow.boards.find((x) => x.id === boardId)!;
  const columns = b.columns.map((c) => ({
    id: c.id,
    name: c.name,
    state: c.state,
    wipLimit: c.wipLimit ?? null,
    workItems: workItemsIn(snapshot, c.id).map(card),
  }));
  return {
    id: b.id,
    name: b.name,
    organizationId: b.organizationId,
    organizationName: rights.organizations.find((o) => o.id === b.organizationId)?.name ?? "",
    levelId: b.levelId,
    levelName: levelName(flow, b.levelId),
    wipLimit: b.wipLimit ?? null,
    inProgress: columns.filter((c) => c.state === "In Progress").reduce((n, c) => n + c.workItems.length, 0),
    columns,
  };
}

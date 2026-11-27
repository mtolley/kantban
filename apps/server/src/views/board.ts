import { permits, stateOf, workItemMetrics, workItemsIn, type MemberId, type Snapshot, type State } from "@kantban/domain";
import { readFlow, readRights, reviveHistory, type Queryable } from "../db/store.ts";

export type Card = {
  id: string;
  title: string;
  description: string;
  state: State;
  owners: string[];
  /** How long it has been In Progress, or null if it has not started or is Done. */
  ageMs: number | null;
  /** A summary of its parent: anyone who sees a Work Item may see its ancestors' summaries. */
  parent: { id: string; title: string; state: State } | null;
};

export type BoardView = {
  id: string;
  name: string;
  organizationId: string;
  levelId: string;
  wipLimit: number | null;
  columns: { id: string; name: string; state: State; wipLimit: number | null; workItems: Card[] }[];
};

/**
 * A Board as a Member sees it, or undefined if they cannot see it (or it does not exist). The rows come from
 * SQL; every rule (who may see it, queue order, States, age) is the domain's.
 */
export async function loadBoardView(db: Queryable, boardId: string, member: MemberId, now: Date): Promise<BoardView | undefined> {
  const rights = await readRights(db);
  const board = await db.selectFrom("boards").select("organization_id").where("id", "=", boardId).executeTakeFirst();
  if (board === undefined || !permits(rights, member, { kind: "view", organizationId: board.organization_id }).allowed) return undefined;

  const items = await db.selectFrom("work_items").select(["id", "parent_id"]).where("board_id", "=", boardId).where("archived", "=", false).execute();
  const parentIds = [...new Set(items.flatMap((w) => (w.parent_id === null ? [] : [w.parent_id])))];
  const parents = parentIds.length === 0 ? [] : await db.selectFrom("work_items").select(["id", "board_id"]).where("id", "in", parentIds).execute();
  const flow = await readFlow(db, {
    boards: [...new Set([boardId, ...parents.map((p) => p.board_id)])],
    workItems: [...items.map((w) => w.id), ...parentIds],
    dependencies: [],
  });
  const snapshot: Snapshot = { rights, flow };
  const history =
    items.length === 0
      ? []
      : (
          await db
            .selectFrom("history")
            .select("payload")
            .where("work_item_id", "in", items.map((w) => w.id))
            .where("kind", "in", ["workItemAdded", "workItemMoved"])
            .orderBy("id")
            .execute()
        ).map((h) => reviveHistory(h.payload));

  const byId = new Map(flow.workItems.map((w) => [w.id, w]));
  const card = (id: string): Card => {
    const w = byId.get(id)!;
    const parent = w.parentId === null ? undefined : byId.get(w.parentId);
    return {
      id,
      title: w.title,
      description: w.description,
      state: stateOf(flow, id)!,
      owners: w.owners,
      ageMs: workItemMetrics(snapshot, history, id, now).age ?? null,
      parent: parent === undefined ? null : { id: parent.id, title: parent.title, state: stateOf(flow, parent.id)! },
    };
  };
  const b = flow.boards.find((x) => x.id === boardId)!;
  return {
    id: b.id,
    name: b.name,
    organizationId: b.organizationId,
    levelId: b.levelId,
    wipLimit: b.wipLimit ?? null,
    columns: b.columns.map((c) => ({
      id: c.id,
      name: c.name,
      state: c.state,
      wipLimit: c.wipLimit ?? null,
      workItems: workItemsIn(snapshot, c.id).map(card),
    })),
  };
}

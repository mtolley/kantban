import type { HistoryEntry, Snapshot } from "@kantban/domain";
import { sql } from "kysely";
import { readFlow, readRights, reviveHistory, type Queryable } from "../db/store.ts";

/** The History kinds that flow metrics are computed from. */
const FLOW_KINDS = ["workItemAdded", "workItemMoved", "dependencyAdded", "dependencyRemoved"];

export type Around = { snapshot: Snapshot; history: HistoryEntry[] };

/**
 * A partial Snapshot around some Work Items, with the flow History of everything in it: the Work Items, every
 * ancestor and descendant, the Dependencies touching any of those, the Work Items at their other ends, and every
 * Board involved. That is enough for the domain's `stateOf`, `workItemMetrics`, `boardMetrics` and
 * `dependenciesOf` to give the answers they would give on the whole Snapshot, and for `visibilityOf` to do so
 * for the Work Items asked about, their ancestors and their descendants. With `otherEnds: "withRelatives"`, the
 * far ends of Dependencies bring their own ancestors and descendants, so `visibilityOf` is right for them too.
 */
export async function loadAround(
  db: Queryable,
  workItemIds: string[],
  options: { otherEnds?: "alone" | "withRelatives"; boards?: string[] } = {},
): Promise<Around> {
  const family = await withRelatives(db, workItemIds);
  const dependencies =
    family.length === 0
      ? []
      : await db
          .selectFrom("dependencies")
          .selectAll()
          .where((eb) => eb.or([eb("dependent_id", "in", family), eb("depends_on_id", "in", family)]))
          .execute();
  // Metrics for a past moment replay History, so what a since-removed Dependency pointed at is needed too.
  const once =
    family.length === 0
      ? []
      : await db
          .selectFrom("history")
          .select(sql<string>`payload->>'dependsOnId'`.as("depends_on_id"))
          .distinct()
          .where("kind", "=", "dependencyAdded")
          .where("work_item_id", "in", family)
          .execute();
  const known = new Set(family);
  const otherEnds = [...new Set([...dependencies.flatMap((d) => [d.dependent_id, d.depends_on_id]), ...once.map((h) => h.depends_on_id)])].filter(
    (id) => !known.has(id),
  );
  const items = [...family, ...(options.otherEnds === "withRelatives" ? await withRelatives(db, otherEnds) : otherEnds)];
  const boards = items.length === 0 ? [] : await db.selectFrom("work_items").select("board_id").distinct().where("id", "in", items).execute();
  const [rights, flow, stored] = await Promise.all([
    readRights(db),
    readFlow(db, {
      boards: [...new Set([...boards.map((b) => b.board_id), ...(options.boards ?? [])])],
      workItems: items,
      dependencies: dependencies.map((d) => d.id),
    }),
    items.length === 0
      ? []
      : db.selectFrom("history").select("payload").where("work_item_id", "in", items).where("kind", "in", FLOW_KINDS).orderBy("id").execute(),
  ]);
  return { snapshot: { rights, flow }, history: stored.map((h) => reviveHistory(h.payload)) };
}

/** The given Work Items with all their ancestors and descendants. */
async function withRelatives(db: Queryable, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const found = await sql<{ id: string }>`
    WITH RECURSIVE down AS (
      SELECT id FROM work_items WHERE id = ANY(${ids})
      UNION
      SELECT w.id FROM work_items w JOIN down ON w.parent_id = down.id
    ), up AS (
      SELECT id, parent_id FROM work_items WHERE id = ANY(${ids})
      UNION
      SELECT w.id, w.parent_id FROM work_items w JOIN up ON w.id = up.parent_id
    )
    SELECT id FROM down UNION SELECT id FROM up
  `.execute(db);
  return found.rows.map((r) => r.id);
}

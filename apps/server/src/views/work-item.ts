import {
  boardMetrics,
  permits,
  dependenciesOf,
  stateOf,
  visibilityOf,
  workItemMetrics,
  type DependencyEnd,
  type MemberId,
  type Snapshot,
  type State,
} from "@kantban/domain";
import { sql } from "kysely";
import { readRights, reviveHistory, type Queryable } from "../db/store.ts";
import { loadAround, type Around } from "./around.ts";
import { canViewBoard, levelName } from "./board.ts";
import { memberNames, named } from "./members.ts";

/** What anyone who can see a Work Item at all may know about it. */
export type Summary = { id: string; title: string; state: State; level: string; visibility: "full" | "summary" };

export type Metrics = {
  /** From first entry into In Progress to last entry into Done; null unless it is Done. */
  cycleTimeMs: number | null;
  /** How long it has been In Progress; null if it has not started or is Done. */
  ageMs: number | null;
  reopens: number;
  /** How long each open Dependency of this Work Item or its descendants has been open. */
  openDependencyAgesMs: number[];
};

type Linked = { id: string; open: boolean; workItem: Summary | null };

export type WorkItemView = Summary & {
  metrics: Metrics;
  parent: Summary | null;
  children: Summary[];
  /** Everything below is present only with full visibility. */
  details: {
    description: string;
    boardId: string;
    boardName: string;
    organizationId: string;
    columnId: string;
    archived: boolean;
    owners: { id: string; name: string }[];
    /** Dependencies at whose far end is a Work Item the Member cannot see carry no Work Item. */
    waitingOn: Linked[];
    neededBy: Linked[];
  } | null;
};

export type TreeNode = Summary & { ageMs: number | null; cycleTimeMs: number | null; openDependencies: number; children: TreeNode[] };

const summaryOf = (snapshot: Snapshot, member: MemberId, id: string): Summary | undefined => {
  const item = snapshot.flow.workItems.find((w) => w.id === id);
  const visibility = visibilityOf(snapshot, member, id);
  if (item === undefined || visibility === "none") return undefined;
  const board = snapshot.flow.boards.find((b) => b.id === item.boardId);
  return { id, title: item.title, state: stateOf(snapshot.flow, id)!, level: levelName(snapshot.flow, board?.levelId ?? ""), visibility };
};

const metricsOf = ({ snapshot, history }: Around, id: string, now: Date): Metrics => {
  const m = workItemMetrics(snapshot, history, id, now);
  return { cycleTimeMs: m.cycleTime ?? null, ageMs: m.age ?? null, reopens: m.reopens ?? 0, openDependencyAgesMs: m.openDependencies ?? [] };
};

/** A Work Item as a Member sees it, or undefined if they cannot see it at all (or it does not exist). */
export async function loadWorkItem(db: Queryable, id: string, member: MemberId, now: Date): Promise<WorkItemView | undefined> {
  const around = await loadAround(db, [id], { otherEnds: "withRelatives" });
  const { snapshot } = around;
  const summary = summaryOf(snapshot, member, id);
  if (summary === undefined) return undefined;
  const item = snapshot.flow.workItems.find((w) => w.id === id)!;
  const board = snapshot.flow.boards.find((b) => b.id === item.boardId)!;
  const present = (ids: string[]) => ids.flatMap((other) => summaryOf(snapshot, member, other) ?? []);
  const linked = (ends: DependencyEnd[]): Linked[] =>
    ends.map((d) => ({ id: d.id, open: d.open, workItem: summaryOf(snapshot, member, d.workItemId) ?? null }));
  const dependencies = dependenciesOf(snapshot.flow, id);
  const names = summary.visibility === "full" ? await memberNames(db, item.owners) : new Map<string, string>();
  return {
    ...summary,
    metrics: metricsOf(around, id, now),
    parent: item.parentId === null ? null : (summaryOf(snapshot, member, item.parentId) ?? null),
    children: present(snapshot.flow.workItems.filter((w) => w.parentId === id && !w.archived).map((w) => w.id)),
    details:
      summary.visibility !== "full"
        ? null
        : {
            description: item.description,
            boardId: board.id,
            boardName: board.name,
            organizationId: board.organizationId,
            columnId: item.columnId,
            archived: item.archived,
            owners: item.owners.map((o) => named(names, o)),
            waitingOn: linked(dependencies.waitingOn),
            neededBy: linked(dependencies.neededBy),
          },
  };
}

/** A Work Item's flow metrics, for anyone who can see it at all. */
export async function loadWorkItemMetrics(db: Queryable, id: string, member: MemberId, now: Date): Promise<Metrics | undefined> {
  const around = await loadAround(db, [id]);
  return visibilityOf(around.snapshot, member, id) === "none" ? undefined : metricsOf(around, id, now);
}

/**
 * A Work Item and everything below it that the Member may see, at summary level: the portfolio drill-down.
 * Archived Work Items are left out.
 */
export async function loadWorkItemTree(db: Queryable, id: string, member: MemberId, now: Date): Promise<TreeNode | undefined> {
  const around = await loadAround(db, [id]);
  const { snapshot } = around;
  const node = (nodeId: string): TreeNode | undefined => {
    const summary = summaryOf(snapshot, member, nodeId);
    if (summary === undefined) return undefined;
    const metrics = metricsOf(around, nodeId, now);
    return {
      ...summary,
      ageMs: metrics.ageMs,
      cycleTimeMs: metrics.cycleTimeMs,
      openDependencies: metrics.openDependencyAgesMs.length,
      children: snapshot.flow.workItems
        .filter((w) => w.parentId === nodeId && !w.archived)
        .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
        .flatMap((w) => node(w.id) ?? []),
    };
  };
  return node(id);
}

export type HistoryView = { position: number; at: string; actor: { id: string; name: string }; kind: string; change: Record<string, unknown> };

/**
 * A Work Item's History, oldest first, for a Member with full visibility of it: "hidden" for one with only
 * summary visibility, undefined for one who cannot see it at all.
 */
export async function loadWorkItemHistory(db: Queryable, id: string, member: MemberId): Promise<HistoryView[] | "hidden" | undefined> {
  const { snapshot } = await loadAround(db, [id]);
  const visibility = visibilityOf(snapshot, member, id);
  if (visibility === "none") return undefined;
  if (visibility !== "full") return "hidden";
  const stored = await db.selectFrom("history").select(["id", "payload"]).where("work_item_id", "=", id).orderBy("id").execute();
  const entries = stored.map((h) => ({ position: Number(h.id), entry: reviveHistory(h.payload) }));
  const names = await memberNames(db, entries.map((e) => e.entry.actor));
  // An entry may name another Work Item: a former parent, or the far end of a Dependency. One the reader
  // cannot see now is left out, as it is everywhere else.
  const NAMING: Record<string, string[]> = { dependencyAdded: ["dependsOnId"], dependencyRemoved: ["dependsOnId"], workItemReparented: ["from", "to"] };
  const mentioned = entries.flatMap(({ entry }) => (NAMING[entry.kind] ?? []).map((key) => (entry as unknown as Record<string, unknown>)[key])).filter((v): v is string => typeof v === "string");
  const others = mentioned.length === 0 ? undefined : (await loadAround(db, [...new Set(mentioned)])).snapshot;
  const hidden = (otherId: unknown) => typeof otherId === "string" && (others === undefined || visibilityOf(others, member, otherId) === "none");
  return entries.map(({ position, entry }) => {
    const { at, actor, kind, ...change } = entry as typeof entry & Record<string, unknown>;
    for (const key of NAMING[kind] ?? []) if (hidden(change[key])) change[key] = null;
    return { position, at: at.toISOString(), actor: named(names, actor), kind, change };
  });
}

export type BoardMetricsView = {
  from: string;
  to: string;
  /** Work Items whose last entry into Done was on this Board in the period. */
  throughput: number;
  /** Work Items In Progress on this Board at the end of the period. */
  wip: number;
  /** Times a WIP Limit on this Board was first exceeded in the period. */
  breaches: number;
  /** How long each open Dependency of this Board's Work Items had been open at the end of the period. */
  openDependencyAgesMs: number[];
  /** The Cycle Time of each Work Item that Throughput counts, where it has one. */
  cycleTimesMs: number[];
};

/** A Board's flow metrics for a period, for a Member who can see the Board. */
export async function loadBoardMetrics(db: Queryable, boardId: string, member: MemberId, from: Date, to: Date): Promise<BoardMetricsView | undefined> {
  if (!(await canViewBoard(db, boardId, member))) return undefined;
  // Work Items that are on the Board now, and any that have ever been on it: they may have finished here.
  const [current, past, breached] = await Promise.all([
    db.selectFrom("work_items").select("id").where("board_id", "=", boardId).execute(),
    db.selectFrom("history").select("work_item_id").distinct().where("board_id", "=", boardId).where("work_item_id", "is not", null).execute(),
    db.selectFrom("history").select("payload").where("board_id", "=", boardId).where("kind", "=", "wipLimitBreached").orderBy("id").execute(),
  ]);
  const ids = [...new Set([...current.map((w) => w.id), ...past.map((h) => h.work_item_id!)])];
  const { snapshot, history } = await loadAround(db, ids, { boards: [boardId] });
  const all = [...history, ...breached.map((h) => reviveHistory(h.payload))];
  const metrics = boardMetrics(snapshot, all, boardId, from, to);
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    throughput: metrics.throughput,
    wip: metrics.wip,
    breaches: metrics.breaches,
    openDependencyAgesMs: metrics.openDependencies,
    cycleTimesMs: metrics.cycleTimes,
  };
}

/**
 * Up to 20 unarchived Work Items whose title contains the text, on Boards the Member can see, optionally only
 * those at one Level: for choosing a parent or the far end of a Dependency.
 */
export async function searchWorkItems(db: Queryable, member: MemberId, search: string, levelId?: string): Promise<(Summary & { boardName: string })[]> {
  const rights = await readRights(db);
  const seen = rights.organizations.filter((o) => permits(rights, member, { kind: "view", organizationId: o.id }).allowed).map((o) => o.id);
  if (seen.length === 0) return [];
  let query = db
    .selectFrom("work_items as w")
    .innerJoin("boards as b", "b.id", "w.board_id")
    .select(["w.id", "b.name as board_name"])
    .where("w.archived", "=", false)
    .where("b.organization_id", "in", seen)
    .where(sql<boolean>`position(lower(${search}) in lower(w.title)) > 0`);
  if (levelId !== undefined) query = query.where("b.level_id", "=", levelId);
  const found = await query.orderBy("w.title").orderBy("w.id").limit(20).execute();
  const { snapshot } = await loadAround(db, found.map((f) => f.id));
  return found.flatMap((f) => {
    const summary = summaryOf(snapshot, member, f.id);
    return summary === undefined ? [] : [{ ...summary, boardName: f.board_name }];
  });
}

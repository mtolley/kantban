import { descendantsOf, stateOf, type BoardId, type State, type WorkItemId } from "./flow.ts";
import type { HistoryEntry, Snapshot } from "./snapshot.ts";

/** Durations are in milliseconds. Archived Work Items have no metrics at all. */
export type WorkItemMetrics = {
  /** From first entry into In Progress to last entry into Done; only for Work Items that are Done. */
  cycleTime?: number;
  /** From first entry into In Progress until now; only for Work Items that have started and are not Done. */
  age?: number;
  /** How many times the Work Item has left Done. */
  reopens?: number;
  /** How long each open Dependency of this Work Item or its descendants has been open. */
  openDependencies?: number[];
};

export function workItemMetrics(
  snapshot: Snapshot,
  history: HistoryEntry[],
  workItemId: WorkItemId,
  now: Date,
): WorkItemMetrics {
  const item = snapshot.flow.workItems.find((w) => w.id === workItemId);
  if (item === undefined || item.archived) return {};

  const transitions = transitionsOf(history, workItemId);
  const firstStart = transitions.find((t) => t.state === "In Progress");
  const lastDone = transitions.findLast((t) => t.state === "Done");
  const reopens = transitions.filter((t, i) => i > 0 && transitions[i - 1]?.state === "Done").length;
  const isDone = stateOf(snapshot.flow, workItemId) === "Done";

  const family = new Set([workItemId, ...descendantsOf(snapshot.flow, workItemId)]);
  return {
    reopens,
    openDependencies: openDependencyAges(snapshot, history, family, now),
    ...(isDone && firstStart !== undefined && lastDone !== undefined
      ? { cycleTime: lastDone.at.getTime() - firstStart.at.getTime() }
      : {}),
    ...(!isDone && firstStart !== undefined ? { age: now.getTime() - firstStart.at.getTime() } : {}),
  };
}

export type BoardMetrics = {
  /** Work Items whose last entry into Done was on this Board within [from, to). */
  throughput: number;
  /** The Cycle Time of each Work Item that Throughput counts, where it has one. */
  cycleTimes: number[];
  /** Work Items In Progress on this Board just before `to`. */
  wip: number;
  /** Times a WIP Limit on this Board (its own or a Column's) was first exceeded within [from, to). */
  breaches: number;
  /** How long each open Dependency of this Board's Work Items had been open, just before `to`. */
  openDependencies: number[];
};

export function boardMetrics(
  snapshot: Snapshot,
  history: HistoryEntry[],
  boardId: BoardId,
  from: Date,
  to: Date,
): BoardMetrics {
  const counted = snapshot.flow.workItems.filter((w) => !w.archived);

  // What Throughput counts, with the Cycle Time of each that has one.
  const finished = counted.flatMap((item) => {
    if (stateOf(snapshot.flow, item.id) !== "Done") return [];
    const transitions = transitionsOf(history, item.id);
    const lastDone = transitions.findLast((t) => t.state === "Done");
    if (lastDone === undefined || lastDone.at < from || lastDone.at >= to || lastDone.boardId !== boardId) return [];
    const firstStart = transitions.find((t) => t.state === "In Progress");
    return [{ cycleTime: firstStart === undefined ? undefined : lastDone.at.getTime() - firstStart.at.getTime() }];
  });

  const wip = counted.filter((item) => {
    const latest = arrivalsOf(history, item.id).findLast((a) => a.at < to);
    return latest !== undefined && latest.state === "In Progress" && latest.boardId === boardId;
  }).length;

  const breaches = history.filter(
    (entry) => entry.kind === "wipLimitBreached" && entry.boardId === boardId && entry.at >= from && entry.at < to,
  ).length;

  const onThisBoard = new Set(counted.filter((w) => w.boardId === boardId).map((w) => w.id));
  return {
    throughput: finished.length,
    cycleTimes: finished.flatMap((f) => f.cycleTime ?? []),
    wip,
    breaches,
    openDependencies: openDependencyAges(snapshot, history, onThisBoard, to),
  };
}

/**
 * How long each Dependency of the given dependents had been open just before `at`.
 * Read from History, so a Dependency removed later still counts for earlier moments.
 * A Dependency is open while the Work Item it depends on is not Done; it is open since it was created,
 * or since that Work Item last left Done, whichever is later. Archived Work Items take no part.
 */
function openDependencyAges(snapshot: Snapshot, history: HistoryEntry[], dependents: Set<WorkItemId>, at: Date): number[] {
  const archived = new Set(snapshot.flow.workItems.filter((w) => w.archived).map((w) => w.id));
  const existing = new Map<string, { dependsOnId: WorkItemId; since: Date }>();
  for (const entry of history) {
    if (entry.at >= at) continue;
    if (entry.kind === "dependencyAdded" && dependents.has(entry.dependentId) && !archived.has(entry.dependentId)) {
      if (!archived.has(entry.dependsOnId)) existing.set(entry.dependencyId, { dependsOnId: entry.dependsOnId, since: entry.at });
    }
    if (entry.kind === "dependencyRemoved") existing.delete(entry.dependencyId);
  }
  return [...existing.values()].flatMap(({ dependsOnId, since }) => {
    const before = transitionsOf(history, dependsOnId).filter((t) => t.at < at);
    if (before.at(-1)?.state === "Done") return [];
    const lastLeftDone = before.findLast((t, i) => i > 0 && before[i - 1]?.state === "Done");
    const openSince = lastLeftDone !== undefined && lastLeftDone.at > since ? lastLeftDone.at : since;
    return [at.getTime() - openSince.getTime()];
  });
}

/**
 * Every time the Work Item changed State, in order. Moves between Columns of the same State, such as
 * a Column being removed or work being tidied within Done, are not flow and must not move the metrics.
 */
function transitionsOf(history: HistoryEntry[], workItemId: WorkItemId): { at: Date; state: State; boardId: BoardId }[] {
  return arrivalsOf(history, workItemId).filter((a, i, all) => i === 0 || all[i - 1]?.state !== a.state);
}

/** Every time the Work Item arrived in a Column (by being added, moved, or derived), in order. */
function arrivalsOf(history: HistoryEntry[], workItemId: WorkItemId): { at: Date; state: State; boardId: BoardId }[] {
  return history.flatMap((entry) =>
    (entry.kind === "workItemMoved" || entry.kind === "workItemAdded") && entry.workItemId === workItemId
      ? [{ at: entry.at, state: entry.to.state, boardId: entry.to.boardId }]
      : [],
  );
}

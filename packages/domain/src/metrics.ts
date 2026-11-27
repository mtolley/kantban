import { stateOf, type BoardId, type State, type WorkItemId } from "./flow.ts";
import type { HistoryEntry, Snapshot } from "./snapshot.ts";

/** Durations are in milliseconds. Archived Work Items have no metrics at all. */
export type WorkItemMetrics = {
  /** From first entry into In Progress to last entry into Done; only for Work Items that are Done. */
  cycleTime?: number;
  /** From first entry into In Progress until now; only for Work Items that have started and are not Done. */
  age?: number;
  /** How many times the Work Item has left Done. */
  reopens?: number;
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

  return {
    reopens,
    ...(isDone && firstStart !== undefined && lastDone !== undefined
      ? { cycleTime: lastDone.at.getTime() - firstStart.at.getTime() }
      : {}),
    ...(!isDone && firstStart !== undefined ? { age: now.getTime() - firstStart.at.getTime() } : {}),
  };
}

export type BoardMetrics = {
  /** Work Items whose last entry into Done was on this Board within [from, to). */
  throughput: number;
  /** Work Items In Progress on this Board just before `to`. */
  wip: number;
  /** Times a WIP Limit on this Board (its own or a Column's) was first exceeded within [from, to). */
  breaches: number;
};

export function boardMetrics(
  snapshot: Snapshot,
  history: HistoryEntry[],
  boardId: BoardId,
  from: Date,
  to: Date,
): BoardMetrics {
  const counted = snapshot.flow.workItems.filter((w) => !w.archived);

  const throughput = counted.filter((item) => {
    if (stateOf(snapshot.flow, item.id) !== "Done") return false;
    const lastDone = transitionsOf(history, item.id).findLast((t) => t.state === "Done");
    return lastDone !== undefined && lastDone.at >= from && lastDone.at < to && lastDone.boardId === boardId;
  }).length;

  const wip = counted.filter((item) => {
    const latest = arrivalsOf(history, item.id).findLast((a) => a.at < to);
    return latest !== undefined && latest.state === "In Progress" && latest.boardId === boardId;
  }).length;

  const breaches = history.filter(
    (entry) => entry.kind === "wipLimitBreached" && entry.boardId === boardId && entry.at >= from && entry.at < to,
  ).length;

  return { throughput, wip, breaches };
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

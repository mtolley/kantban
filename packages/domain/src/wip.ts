import { stateOf, type BoardId, type ColumnId, type Flow } from "./flow.ts";
import type { MemberId } from "./rights.ts";

export type BreachHistoryEntry = {
  at: Date;
  actor: MemberId;
  kind: "wipLimitBreached";
  boardId: BoardId;
  /** Absent for a Board's own WIP Limit. */
  columnId?: ColumnId;
  limit: number;
  count: number;
};

/**
 * The Breaches caused by going from `before` to `after`: every WIP Limit whose count has just gone over it,
 * whatever the cause. A limit that was already exceeded before does not breach again (ADR 0001).
 */
export function breachesBetween(before: Flow, after: Flow, stamp: { at: Date; actor: MemberId }): BreachHistoryEntry[] {
  return after.boards.flatMap((board) => {
    const was = before.boards.find((b) => b.id === board.id);
    const breaches: BreachHistoryEntry[] = [];

    const boardCount = (flow: Flow) =>
      flow.workItems.filter((w) => w.boardId === board.id && !w.archived && stateOf(flow, w.id) === "In Progress").length;
    if (board.wipLimit !== undefined && boardCount(after) > board.wipLimit && !over(was?.wipLimit, boardCount(before))) {
      breaches.push({ ...stamp, kind: "wipLimitBreached", boardId: board.id, limit: board.wipLimit, count: boardCount(after) });
    }

    for (const column of board.columns) {
      const columnCount = (flow: Flow) => flow.workItems.filter((w) => w.columnId === column.id && !w.archived).length;
      const previousLimit = was?.columns.find((c) => c.id === column.id)?.wipLimit;
      if (column.wipLimit !== undefined && columnCount(after) > column.wipLimit && !over(previousLimit, columnCount(before))) {
        breaches.push({
          ...stamp,
          kind: "wipLimitBreached",
          boardId: board.id,
          columnId: column.id,
          limit: column.wipLimit,
          count: columnCount(after),
        });
      }
    }
    return breaches;
  });
}

const over = (limit: number | undefined, count: number) => limit !== undefined && count > limit;

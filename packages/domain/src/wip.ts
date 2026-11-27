import type { Board, BoardId, ColumnId, Flow, Stamp } from "./flow.ts";

export type BreachHistoryEntry = Stamp & {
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
export function breachesBetween(before: Flow, after: Flow, stamp: Stamp): BreachHistoryEntry[] {
  const countsBefore = counts(before);
  const countsAfter = counts(after);
  const boardsBefore = new Map(before.boards.map((b) => [b.id, b]));

  return after.boards.flatMap((board) => {
    const was = boardsBefore.get(board.id);
    const columnLimitsBefore = new Map(was?.columns.map((c) => [c.id, c.wipLimit]));
    const limits: { limit: number | undefined; previous: number | undefined; count: (c: Counts) => number; columnId?: ColumnId }[] = [
      { limit: board.wipLimit, previous: was?.wipLimit, count: (c: Counts) => c.inProgressByBoard.get(board.id) ?? 0 },
      ...board.columns.map((column) => ({
        limit: column.wipLimit,
        previous: columnLimitsBefore.get(column.id),
        count: (c: Counts) => c.byColumn.get(column.id) ?? 0,
        columnId: column.id,
      })),
    ];
    return limits.flatMap(({ limit, previous, count, columnId }): BreachHistoryEntry[] => {
      if (limit === undefined) return [];
      const now = count(countsAfter);
      const wasOver = previous !== undefined && count(countsBefore) > previous;
      if (now <= limit || wasOver) return [];
      return [{ ...stamp, kind: "wipLimitBreached", boardId: board.id, ...(columnId === undefined ? {} : { columnId }), limit, count: now }];
    });
  });
}

/** What WIP Limits count: a Column its unarchived Work Items, a Board its unarchived Work Items In Progress. */
type Counts = { byColumn: Map<ColumnId, number>; inProgressByBoard: Map<BoardId, number> };

/** Counts every Column and Board in one pass over the Work Items. */
function counts(flow: Flow): Counts {
  const columns = new Map<ColumnId, { board: Board; state: string }>();
  for (const board of flow.boards) for (const c of board.columns) columns.set(c.id, { board, state: c.state });

  const result: Counts = { byColumn: new Map(), inProgressByBoard: new Map() };
  const increment = <K>(map: Map<K, number>, key: K) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const item of flow.workItems) {
    const column = item.archived ? undefined : columns.get(item.columnId);
    if (column === undefined) continue;
    increment(result.byColumn, item.columnId);
    if (column.state === "In Progress") increment(result.inProgressByBoard, column.board.id);
  }
  return result;
}

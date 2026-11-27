import { conflict, forbidden, invalid, notFound, type Refusal } from "./refusal.ts";
import {
  STATES,
  boardOfColumn,
  inOrder,
  levelOf,
  move,
  type Board,
  type BoardId,
  type ColumnId,
  type Flow,
  type FlowHistoryEntry,
  type LevelId,
  type Stamp,
  type State,
} from "./flow.ts";
import { permits, type MemberId, type OrganizationId, type Rights } from "./rights.ts";

type Column = Board["columns"][number];
type ColumnSpec = { id: ColumnId; name: string; state: State };

export type BoardCommand =
  | { kind: "createBoard"; boardId: BoardId; name: string; organizationId: OrganizationId; levelId: LevelId; columns: ColumnSpec[] }
  | { kind: "addColumn"; boardId: BoardId; column: ColumnSpec; position: number }
  | { kind: "renameColumn"; columnId: ColumnId; name: string }
  | { kind: "reorderColumns"; boardId: BoardId; columnIds: ColumnId[] }
  | { kind: "remapColumn"; columnId: ColumnId; state: State }
  | { kind: "removeColumn"; columnId: ColumnId; destinationColumnId: ColumnId }
  /** Without `columnId`, sets the Board's WIP Limit. A `null` limit removes it. */
  | { kind: "setWipLimit"; boardId: BoardId; columnId?: ColumnId; limit: number | null };

export type BoardHistoryEntry = Stamp &
  (
    | { kind: "boardCreated"; boardId: BoardId; name: string; organizationId: OrganizationId; levelId: LevelId; columns: ColumnSpec[] }
    | { kind: "columnAdded"; boardId: BoardId; column: ColumnSpec; position: number }
    | { kind: "columnRenamed"; boardId: BoardId; columnId: ColumnId; from: string; to: string }
    | { kind: "columnsReordered"; boardId: BoardId; from: ColumnId[]; to: ColumnId[] }
    | { kind: "columnRemapped"; boardId: BoardId; columnId: ColumnId; from: State; to: State }
    | { kind: "columnRemoved"; boardId: BoardId; columnId: ColumnId; destinationColumnId: ColumnId }
    | { kind: "wipLimitSet"; boardId: BoardId; columnId?: ColumnId; limit: number | null }
  );

export type BoardOutcome =
  | { ok: true; flow: Flow; history: (BoardHistoryEntry | FlowHistoryEntry)[] }
  | Refusal;


export function executeBoard(rights: Rights, flow: Flow, actor: MemberId, command: BoardCommand, at: Date): BoardOutcome {
  const stamp = { at, actor };
  if (command.kind === "createBoard") return createBoard(rights, flow, stamp, command);

  // Commands name either their Board or one of its Columns; find the Board (and Column) once.
  const target =
    command.kind === "addColumn" || command.kind === "reorderColumns" || command.kind === "setWipLimit"
      ? { board: flow.boards.find((b) => b.id === command.boardId), column: undefined }
      : locateColumn(flow, command.columnId);
  const { board } = target;
  if (board === undefined) return notFound("No such Board or Column");
  const decision = permits(rights, actor, { kind: "manageBoards", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };

  switch (command.kind) {
    case "addColumn": {
      if (boardOfColumn(flow, command.column.id) !== undefined) return conflict("A Column with this identity already exists");
      const columns = [...board.columns];
      columns.splice(Math.max(0, Math.min(command.position, columns.length)), 0, command.column);
      return changed(flow, { ...board, columns }, [
        { ...stamp, kind: "columnAdded", boardId: board.id, column: command.column, position: command.position },
      ]);
    }
    case "renameColumn": {
      const column = target.column!;
      return changed(flow, replaceColumn(board, { ...column, name: command.name }), [
        { ...stamp, kind: "columnRenamed", boardId: board.id, columnId: column.id, from: column.name, to: command.name },
      ]);
    }
    case "reorderColumns": {
      const current = board.columns.map((c) => c.id);
      const isPermutation =
        command.columnIds.length === current.length && current.every((id) => command.columnIds.includes(id));
      if (!isPermutation) return invalid("A reorder must name every Column of the Board exactly once");
      const byId = new Map(board.columns.map((c) => [c.id, c]));
      const columns = command.columnIds.map((id) => byId.get(id)!);
      return changed(flow, { ...board, columns }, [
        { ...stamp, kind: "columnsReordered", boardId: board.id, from: current, to: command.columnIds },
      ]);
    }
    case "remapColumn": {
      const column = target.column!;
      if (flow.workItems.some((w) => w.columnId === column.id && !w.archived)) {
        return invalid("A Column's State can only be changed while it is empty");
      }
      const remapped = replaceColumn(board, { ...column, state: command.state });
      const missing = missingState(remapped.columns);
      if (missing !== undefined) return invalid(`A Board needs at least one Column for ${missing}`);
      return changed(flow, remapped, [
        { ...stamp, kind: "columnRemapped", boardId: board.id, columnId: column.id, from: column.state, to: command.state },
      ]);
    }
    case "removeColumn": {
      const column = target.column!;
      const destination = board.columns.find((c) => c.id === command.destinationColumnId);
      if (destination === undefined || destination.id === column.id) {
        return invalid("Choose another Column on this Board to receive the Work Items");
      }
      // Same State only, so removing a Column never changes anyone's State or derived States above.
      if (destination.state !== column.state) return invalid("Work Items can only be sent to a Column of the same State");
      // In their existing order, so they keep it at the bottom of the destination.
      const relocated = inOrder(flow, column.id).reduce((change, w) => {
          const moved = move(change.flow, w.id, destination.id, false, stamp);
          return { flow: moved.flow, history: [...change.history, ...moved.history] };
        }, { flow, history: [] as FlowHistoryEntry[] });
      return changed(relocated.flow, { ...board, columns: board.columns.filter((c) => c.id !== column.id) }, [
        ...relocated.history,
        { ...stamp, kind: "columnRemoved", boardId: board.id, columnId: column.id, destinationColumnId: destination.id },
      ]);
    }
    case "setWipLimit": {
      const { columnId, limit } = command;
      if (limit !== null && !(Number.isInteger(limit) && limit >= 0)) {
        return invalid("A WIP Limit must be a whole number of zero or more");
      }
      if (columnId !== undefined && !board.columns.some((c) => c.id === columnId)) {
        return notFound("No such Column on this Board");
      }
      const updated: Board =
        columnId === undefined
          ? withWipLimit(board, limit)
          : { ...board, columns: board.columns.map((c) => (c.id === columnId ? withWipLimit(c, limit) : c)) };
      return changed(flow, updated, [
        { ...stamp, kind: "wipLimitSet", boardId: board.id, ...(columnId === undefined ? {} : { columnId }), limit },
      ]);
    }
  }
}

function createBoard(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<BoardCommand, { kind: "createBoard" }>,
): BoardOutcome {
  const { boardId, name, organizationId, levelId, columns } = command;
  const decision = permits(rights, stamp.actor, { kind: "manageBoards", organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  if (flow.boards.some((b) => b.id === boardId)) return conflict("A Board with this identity already exists");
  if (
    columns.some((c) => boardOfColumn(flow, c.id) !== undefined) ||
    new Set(columns.map((c) => c.id)).size !== columns.length
  ) {
    return conflict("A Column with this identity already exists");
  }
  const missing = missingState(columns);
  if (missing !== undefined) return invalid(`A Board needs at least one Column for ${missing}`);
  const board: Board = { id: boardId, name, organizationId, levelId, columns };
  if (levelOf(rights, flow, board) === undefined) {
    return invalid("That Level is not in the Level Scheme that applies to this Organization");
  }
  return {
    ok: true,
    flow: { ...flow, boards: [...flow.boards, board] },
    history: [{ ...stamp, kind: "boardCreated", boardId, name, organizationId, levelId, columns }],
  };
}

function locateColumn(flow: Flow, columnId: ColumnId): { board: Board | undefined; column: Column | undefined } {
  const board = boardOfColumn(flow, columnId);
  return { board, column: board?.columns.find((c) => c.id === columnId) };
}

function replaceColumn(board: Board, column: Column): Board {
  return { ...board, columns: board.columns.map((c) => (c.id === column.id ? column : c)) };
}

/** `x` with its WIP Limit set to `limit`, or removed when `limit` is null. */
function withWipLimit<T extends { wipLimit?: number }>(
  { wipLimit: _, ...rest }: T,
  limit: number | null,
): Omit<T, "wipLimit"> & { wipLimit?: number } {
  return limit === null ? rest : { ...rest, wipLimit: limit };
}

function changed(flow: Flow, board: Board, history: (BoardHistoryEntry | FlowHistoryEntry)[]): BoardOutcome {
  return { ok: true, flow: { ...flow, boards: flow.boards.map((b) => (b.id === board.id ? board : b)) }, history };
}

function missingState(columns: { state: State }[]): State | undefined {
  return STATES.find((state) => !columns.some((c) => c.state === state));
}

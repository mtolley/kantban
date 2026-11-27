import { levelOf, type BoardId, type ColumnId, type Flow, type FlowHistoryEntry, type LevelId, type State } from "./flow.ts";
import { permits, type MemberId, type OrganizationId, type Rights } from "./rights.ts";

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

type Stamp = { at: Date; actor: MemberId };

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
  | { ok: false; reason: string };

type Board = Flow["boards"][number];

const STATES: readonly State[] = ["Not Started", "In Progress", "Done"];

export function executeBoard(rights: Rights, flow: Flow, actor: MemberId, command: BoardCommand, at: Date): BoardOutcome {
  const stamp = { at, actor };
  if (command.kind === "createBoard") return createBoard(rights, flow, stamp, command);

  const board =
    "boardId" in command
      ? flow.boards.find((b) => b.id === command.boardId)
      : flow.boards.find((b) => b.columns.some((c) => c.id === command.columnId));
  if (board === undefined) return { ok: false, reason: "No such Board or Column" };
  const decision = permits(rights, actor, { kind: "manageBoards", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason };

  switch (command.kind) {
    case "addColumn": {
      if (columnIdInUse(flow, command.column.id)) return { ok: false, reason: "A Column with this identity already exists" };
      const columns = [...board.columns];
      columns.splice(Math.max(0, Math.min(command.position, columns.length)), 0, command.column);
      return changed(flow, { ...board, columns }, [
        { ...stamp, kind: "columnAdded", boardId: board.id, column: command.column, position: command.position },
      ]);
    }
    case "renameColumn": {
      const from = board.columns.find((c) => c.id === command.columnId)?.name ?? "";
      const columns = board.columns.map((c) => (c.id === command.columnId ? { ...c, name: command.name } : c));
      return changed(flow, { ...board, columns }, [
        { ...stamp, kind: "columnRenamed", boardId: board.id, columnId: command.columnId, from, to: command.name },
      ]);
    }
    case "reorderColumns": {
      const current = board.columns.map((c) => c.id);
      const isPermutation =
        command.columnIds.length === current.length &&
        new Set(command.columnIds).size === current.length &&
        command.columnIds.every((id) => current.includes(id));
      if (!isPermutation) return { ok: false, reason: "A reorder must name every Column of the Board exactly once" };
      const columns = command.columnIds.flatMap((id) => board.columns.filter((c) => c.id === id));
      return changed(flow, { ...board, columns }, [
        { ...stamp, kind: "columnsReordered", boardId: board.id, from: current, to: command.columnIds },
      ]);
    }
    case "remapColumn": {
      const column = board.columns.find((c) => c.id === command.columnId);
      if (column === undefined) return { ok: false, reason: "No such Column" };
      if (flow.workItems.some((w) => w.columnId === column.id && !w.archived)) {
        return { ok: false, reason: "A Column's State can only be changed while it is empty" };
      }
      const columns = board.columns.map((c) => (c.id === column.id ? { ...c, state: command.state } : c));
      const missing = missingState(columns);
      if (missing !== undefined) return { ok: false, reason: `A Board needs at least one Column for ${missing}` };
      return changed(flow, { ...board, columns }, [
        { ...stamp, kind: "columnRemapped", boardId: board.id, columnId: column.id, from: column.state, to: command.state },
      ]);
    }
    case "removeColumn": {
      const column = board.columns.find((c) => c.id === command.columnId);
      const destination = board.columns.find((c) => c.id === command.destinationColumnId);
      if (column === undefined || destination === undefined || destination.id === column.id) {
        return { ok: false, reason: "Choose another Column on this Board to receive the Work Items" };
      }
      // Same State only, so removing a Column never changes anyone's State or derived States above.
      if (destination.state !== column.state) {
        return { ok: false, reason: "Work Items can only be sent to a Column of the same State" };
      }
      const moving = flow.workItems.filter((w) => w.columnId === column.id);
      const moves: FlowHistoryEntry[] = moving.map((w) => ({
        ...stamp,
        kind: "workItemMoved",
        workItemId: w.id,
        derived: false,
        from: { columnId: column.id, state: column.state },
        to: { columnId: destination.id, state: destination.state },
      }));
      const relocated: Flow = {
        ...flow,
        workItems: flow.workItems.map((w) => (w.columnId === column.id ? { ...w, columnId: destination.id } : w)),
      };
      return changed(relocated, { ...board, columns: board.columns.filter((c) => c.id !== column.id) }, [
        ...moves,
        { ...stamp, kind: "columnRemoved", boardId: board.id, columnId: column.id, destinationColumnId: destination.id },
      ]);
    }
    case "setWipLimit": {
      const { columnId, limit } = command;
      if (limit !== null && !(Number.isInteger(limit) && limit >= 0)) {
        return { ok: false, reason: "A WIP Limit must be a whole number of zero or more" };
      }
      const withLimit = <T extends { wipLimit?: number }>(x: T): T => {
        const { wipLimit: _, ...rest } = x;
        return (limit === null ? rest : { ...rest, wipLimit: limit }) as T;
      };
      let updated: Board;
      if (columnId === undefined) {
        updated = withLimit(board);
      } else {
        if (!board.columns.some((c) => c.id === columnId)) return { ok: false, reason: "No such Column on this Board" };
        updated = { ...board, columns: board.columns.map((c) => (c.id === columnId ? withLimit(c) : c)) };
      }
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
  if (!decision.allowed) return { ok: false, reason: decision.reason };
  if (flow.boards.some((b) => b.id === boardId)) return { ok: false, reason: "A Board with this identity already exists" };
  if (columns.some((c) => columnIdInUse(flow, c.id)) || new Set(columns.map((c) => c.id)).size !== columns.length) {
    return { ok: false, reason: "A Column with this identity already exists" };
  }
  const missing = missingState(columns);
  if (missing !== undefined) return { ok: false, reason: `A Board needs at least one Column for ${missing}` };
  const board: Board = { id: boardId, name, organizationId, levelId, columns };
  if (levelOf(rights, flow, board) === undefined) {
    return { ok: false, reason: "That Level is not in the Level Scheme that applies to this Organization" };
  }
  return {
    ok: true,
    flow: { ...flow, boards: [...flow.boards, board] },
    history: [{ ...stamp, kind: "boardCreated", boardId, name, organizationId, levelId, columns }],
  };
}

function changed(flow: Flow, board: Board, history: (BoardHistoryEntry | FlowHistoryEntry)[]): BoardOutcome {
  return { ok: true, flow: { ...flow, boards: flow.boards.map((b) => (b.id === board.id ? board : b)) }, history };
}

function columnIdInUse(flow: Flow, columnId: ColumnId): boolean {
  return flow.boards.some((b) => b.columns.some((c) => c.id === columnId));
}

function missingState(columns: { state: State }[]): State | undefined {
  return STATES.find((state) => !columns.some((c) => c.state === state));
}

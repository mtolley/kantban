import { conflict, forbidden, invalid, notFound, type Refusal } from "./refusal.ts";
import { rankBetween } from "./rank.ts";
import { permits, type MemberId, type OrganizationId, type Rights } from "./rights.ts";

/** The fixed States every Column maps to, in flow order. */
export const STATES = ["Not Started", "In Progress", "Done"] as const;
export type State = (typeof STATES)[number];
export type LevelId = string;
export type BoardId = string;
export type ColumnId = string;
export type WorkItemId = string;
export type DependencyId = string;

export type Flow = {
  /** Levels top first; each has a stable id that Boards refer to, and a display name such as "Initiative". */
  levelSchemes: { id: string; organizationId: OrganizationId; levels: { id: LevelId; name: string }[] }[];
  boards: {
    id: BoardId;
    name: string;
    organizationId: OrganizationId;
    levelId: LevelId;
    /** Soft cap on the Board's Work Items that are In Progress. */
    wipLimit?: number;
    /** In display order. */
    columns: { id: ColumnId; name: string; state: State; wipLimit?: number }[];
  }[];
  workItems: {
    id: WorkItemId;
    boardId: BoardId;
    columnId: ColumnId;
    parentId: WorkItemId | null;
    archived: boolean;
    /** Sorts the Work Item within its Column; see ADR 0006. */
    rank: string;
    title: string;
    description: string;
    /** The Members working on it; informational only. */
    owners: MemberId[];
  }[];
  /** `dependentId` needs `dependsOnId` to finish first; a flag, never a block (ADR 0001). */
  dependencies: { id: DependencyId; dependentId: WorkItemId; dependsOnId: WorkItemId }[];
};

export type FlowCommand =
  /** Lands at the bottom of the Column unless `beforeWorkItemId` names a spot. */
  | { kind: "moveWorkItem"; workItemId: WorkItemId; columnId: ColumnId; beforeWorkItemId?: WorkItemId }
  | {
      kind: "addWorkItem";
      workItemId: WorkItemId;
      columnId: ColumnId;
      parentId: WorkItemId | null;
      title: string;
      description?: string;
    }
  | { kind: "editWorkItem"; workItemId: WorkItemId; title?: string; description?: string }
  | { kind: "addOwner"; workItemId: WorkItemId; memberId: MemberId }
  | { kind: "removeOwner"; workItemId: WorkItemId; memberId: MemberId }
  | { kind: "reparentWorkItem"; workItemId: WorkItemId; parentId: WorkItemId | null }
  | { kind: "archiveWorkItem"; workItemId: WorkItemId }
  | { kind: "moveWorkItemToBoard"; workItemId: WorkItemId; boardId: BoardId }
  /** Places the Work Item before another in its Column, or at the bottom when `beforeWorkItemId` is null. */
  | { kind: "reorderWorkItem"; workItemId: WorkItemId; beforeWorkItemId: WorkItemId | null };

/** Where a Work Item was: recorded in full so History never depends on Boards as they are today. */
type Position = { boardId: BoardId; columnId: ColumnId; state: State };

export type FlowHistoryEntry =
  | {
      at: Date;
      actor: MemberId;
      kind: "workItemMoved";
      workItemId: WorkItemId;
      /** True when the move came from roll-up rather than from the actor directly. */
      derived: boolean;
      from: Position;
      to: Position;
    }
  | { at: Date; actor: MemberId; kind: "workItemAdded"; workItemId: WorkItemId; to: Position }
  | {
      at: Date;
      actor: MemberId;
      kind: "workItemReparented";
      workItemId: WorkItemId;
      from: WorkItemId | null;
      to: WorkItemId | null;
    }
  | { at: Date; actor: MemberId; kind: "workItemArchived"; workItemId: WorkItemId }
  | {
      at: Date;
      actor: MemberId;
      kind: "workItemEdited";
      workItemId: WorkItemId;
      title?: { from: string; to: string };
      description?: { from: string; to: string };
    }
  | { at: Date; actor: MemberId; kind: "ownerAdded"; workItemId: WorkItemId; memberId: MemberId }
  | { at: Date; actor: MemberId; kind: "ownerRemoved"; workItemId: WorkItemId; memberId: MemberId }
  | {
      at: Date;
      actor: MemberId;
      kind: "workItemReordered";
      workItemId: WorkItemId;
      columnId: ColumnId;
      beforeWorkItemId: WorkItemId | null;
    };

export type FlowOutcome = { ok: true; flow: Flow; history: FlowHistoryEntry[] } | Refusal;

/** Who did it and when: stamped on every History entry a command produces. */
export type Stamp = { actor: MemberId; at: Date };

export function executeFlow(
  rights: Rights,
  flow: Flow,
  actor: MemberId,
  command: FlowCommand,
  at: Date,
): FlowOutcome {
  const stamp = { actor, at };
  switch (command.kind) {
    case "moveWorkItem":
      return moveWorkItem(rights, flow, stamp, command);
    case "addWorkItem":
      return addWorkItem(rights, flow, stamp, command);
    case "reparentWorkItem":
      return reparentWorkItem(rights, flow, stamp, command);
    case "archiveWorkItem":
      return archiveWorkItem(rights, flow, stamp, command);
    case "moveWorkItemToBoard":
      return moveWorkItemToBoard(rights, flow, stamp, command);
    case "reorderWorkItem":
      return reorderWorkItem(rights, flow, stamp, command);
    case "editWorkItem":
      return editWorkItem(rights, flow, stamp, command);
    case "addOwner":
    case "removeOwner":
      return changeOwner(rights, flow, stamp, command);
  }
}

function moveWorkItem(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "moveWorkItem" }>,
): FlowOutcome {
  const item = flow.workItems.find((w) => w.id === command.workItemId);
  if (item === undefined) return notFound("No such Work Item");
  if (item.archived) return invalid("An Archived Work Item cannot be moved");
  const board = flow.boards.find((b) => b.id === item.boardId);
  if (board === undefined) return notFound("No such Board");
  const target = board.columns.find((c) => c.id === command.columnId);
  if (target === undefined) return invalid("That Column is not on this Work Item's Board");
  const decision = permits(rights, stamp.actor, { kind: "contribute", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  if (derivedState(flow, item.id) !== undefined && target.state !== stateOf(flow, item.id)) {
    return invalid("A Work Item with children takes its State from them and cannot be moved to another State");
  }

  let rank: string | undefined;
  if (command.beforeWorkItemId !== undefined) {
    rank = rankAt(flow, command.columnId, command.beforeWorkItemId, item.id);
    if (rank === undefined) return invalid("A Work Item can only be placed before another in the same Column");
  }

  const moved = move(flow, command.workItemId, command.columnId, false, stamp, rank);
  const rolled = rollUp(moved.flow, command.workItemId, stamp);
  if (refused(rolled)) return rolled;
  return { ok: true, flow: rolled.flow, history: [...moved.history, ...rolled.history] };
}

function addWorkItem(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "addWorkItem" }>,
): FlowOutcome {
  if (flow.workItems.some((w) => w.id === command.workItemId)) {
    return conflict("A Work Item with this identity already exists");
  }
  if (command.title.trim() === "") return invalid("A Work Item needs a title");
  const board = boardOfColumn(flow, command.columnId);
  const column = board?.columns.find((c) => c.id === command.columnId);
  if (board === undefined || column === undefined) return notFound("No such Column");
  const decision = permits(rights, stamp.actor, { kind: "contribute", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  if (command.parentId !== null) {
    const problem = parentProblem(rights, flow, stamp.actor, board, command.parentId);
    if (problem !== undefined) return problem;
  }

  const added: Flow = {
    ...flow,
    workItems: [
      ...flow.workItems,
      {
        id: command.workItemId,
        boardId: board.id,
        columnId: column.id,
        parentId: command.parentId,
        archived: false,
        rank: bottomRank(flow, column.id),
        title: command.title.trim(),
        description: command.description ?? "",
        owners: [],
      },
    ],
  };
  const rolled = rollUp(added, command.workItemId, stamp);
  if (refused(rolled)) return rolled;
  const entry: FlowHistoryEntry = {
    ...stamp,
    kind: "workItemAdded",
    workItemId: command.workItemId,
    to: { boardId: board.id, columnId: column.id, state: column.state },
  };
  return { ok: true, flow: rolled.flow, history: [entry, ...rolled.history] };
}

function reparentWorkItem(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "reparentWorkItem" }>,
): FlowOutcome {
  const item = flow.workItems.find((w) => w.id === command.workItemId);
  const board = flow.boards.find((b) => b.id === item?.boardId);
  if (item === undefined || board === undefined) return notFound("No such Work Item");
  const decision = permits(rights, stamp.actor, { kind: "contribute", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  if (command.parentId !== null) {
    const problem = parentProblem(rights, flow, stamp.actor, board, command.parentId);
    if (problem !== undefined) return problem;
  }

  const reparented: Flow = {
    ...flow,
    workItems: flow.workItems.map((w) => (w.id === item.id ? { ...w, parentId: command.parentId } : w)),
  };
  const oldChain = item.parentId === null ? { flow: reparented, history: [] } : reDerive(reparented, item.parentId, stamp);
  if (refused(oldChain)) return oldChain;
  const newChain = rollUp(oldChain.flow, item.id, stamp);
  if (refused(newChain)) return newChain;
  const entry: FlowHistoryEntry = {
    ...stamp,
    kind: "workItemReparented",
    workItemId: item.id,
    from: item.parentId,
    to: command.parentId,
  };
  return { ok: true, flow: newChain.flow, history: [entry, ...oldChain.history, ...newChain.history] };
}

function archiveWorkItem(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "archiveWorkItem" }>,
): FlowOutcome {
  const item = flow.workItems.find((w) => w.id === command.workItemId);
  const board = flow.boards.find((b) => b.id === item?.boardId);
  if (item === undefined || board === undefined) return notFound("No such Work Item");
  if (item.archived) return conflict("This Work Item is already Archived");
  const decision = permits(rights, stamp.actor, { kind: "contribute", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };

  // Children are detached, not archived: their work still stands on its own Boards.
  const children = flow.workItems.filter((w) => w.parentId === item.id);
  const archived: Flow = {
    ...flow,
    workItems: flow.workItems.map((w) =>
      w.id === item.id ? { ...w, archived: true } : w.parentId === item.id ? { ...w, parentId: null } : w,
    ),
  };
  const rolled = rollUp(archived, item.id, stamp);
  if (refused(rolled)) return rolled;
  const history: FlowHistoryEntry[] = [
    { ...stamp, kind: "workItemArchived", workItemId: item.id },
    ...children.map(
      (child): FlowHistoryEntry => ({ ...stamp, kind: "workItemReparented", workItemId: child.id, from: item.id, to: null }),
    ),
    ...rolled.history,
  ];
  return { ok: true, flow: rolled.flow, history };
}

function reorderWorkItem(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "reorderWorkItem" }>,
): FlowOutcome {
  const item = flow.workItems.find((w) => w.id === command.workItemId);
  const board = flow.boards.find((b) => b.id === item?.boardId);
  if (item === undefined || board === undefined) return notFound("No such Work Item");
  if (item.archived) return invalid("An Archived Work Item cannot be moved");
  const decision = permits(rights, stamp.actor, { kind: "contribute", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  const rank = rankAt(flow, item.columnId, command.beforeWorkItemId, item.id);
  if (rank === undefined) return invalid("A Work Item can only be placed before another in the same Column");

  return {
    ok: true,
    flow: { ...flow, workItems: flow.workItems.map((w) => (w.id === item.id ? { ...w, rank } : w)) },
    history: [
      {
        ...stamp,
        kind: "workItemReordered",
        workItemId: item.id,
        columnId: item.columnId,
        beforeWorkItemId: command.beforeWorkItemId,
      },
    ],
  };
}

type WorkItem = Flow["workItems"][number];

/** The Work Item and its Board, if it exists, is not Archived, and the actor may contribute to it. */
function contributable(
  rights: Rights,
  flow: Flow,
  actor: MemberId,
  workItemId: WorkItemId,
): { item: WorkItem; board: Board } | Refusal {
  const item = flow.workItems.find((w) => w.id === workItemId);
  const board = flow.boards.find((b) => b.id === item?.boardId);
  if (item === undefined || board === undefined) return notFound("No such Work Item");
  if (item.archived) return invalid("An Archived Work Item cannot be changed");
  const decision = permits(rights, actor, { kind: "contribute", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  return { item, board };
}

function replaceWorkItem(flow: Flow, item: WorkItem): Flow {
  return { ...flow, workItems: flow.workItems.map((w) => (w.id === item.id ? item : w)) };
}

function editWorkItem(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "editWorkItem" }>,
): FlowOutcome {
  const found = contributable(rights, flow, stamp.actor, command.workItemId);
  if ("ok" in found) return found;
  const { item } = found;
  const title = command.title?.trim();
  if (title === "") return invalid("A Work Item needs a title");

  const edited = { ...item, title: title ?? item.title, description: command.description ?? item.description };
  return {
    ok: true,
    flow: replaceWorkItem(flow, edited),
    history: [
      {
        ...stamp,
        kind: "workItemEdited",
        workItemId: item.id,
        ...(edited.title === item.title ? {} : { title: { from: item.title, to: edited.title } }),
        ...(edited.description === item.description ? {} : { description: { from: item.description, to: edited.description } }),
      },
    ],
  };
}

function changeOwner(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "addOwner" | "removeOwner" }>,
): FlowOutcome {
  const found = contributable(rights, flow, stamp.actor, command.workItemId);
  if ("ok" in found) return found;
  const { item } = found;
  const isOwner = item.owners.includes(command.memberId);

  if (command.kind === "addOwner") {
    if (!rights.grants.some((g) => g.memberId === command.memberId)) return invalid("Only a Member can be an Owner");
    if (isOwner) return conflict("Already an Owner of this Work Item");
    return {
      ok: true,
      flow: replaceWorkItem(flow, { ...item, owners: [...item.owners, command.memberId] }),
      history: [{ ...stamp, kind: "ownerAdded", workItemId: item.id, memberId: command.memberId }],
    };
  }
  if (!isOwner) return conflict("Not an Owner of this Work Item");
  return {
    ok: true,
    flow: replaceWorkItem(flow, { ...item, owners: item.owners.filter((m) => m !== command.memberId) }),
    history: [{ ...stamp, kind: "ownerRemoved", workItemId: item.id, memberId: command.memberId }],
  };
}

function moveWorkItemToBoard(
  rights: Rights,
  flow: Flow,
  stamp: Stamp,
  command: Extract<FlowCommand, { kind: "moveWorkItemToBoard" }>,
): FlowOutcome {
  const item = flow.workItems.find((w) => w.id === command.workItemId);
  const from = flow.boards.find((b) => b.id === item?.boardId);
  if (item === undefined || from === undefined) return notFound("No such Work Item");
  if (item.archived) return invalid("An Archived Work Item cannot be moved");
  const to = flow.boards.find((b) => b.id === command.boardId);
  if (to === undefined) return notFound("No such Board");
  for (const organizationId of [from.organizationId, to.organizationId]) {
    const decision = permits(rights, stamp.actor, { kind: "contribute", organizationId });
    if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  }
  const fromLevel = levelOf(rights, flow, from);
  const toLevel = levelOf(rights, flow, to);
  if (fromLevel === undefined || toLevel === undefined || fromLevel.schemeId !== toLevel.schemeId || fromLevel.index !== toLevel.index) {
    return invalid("A Work Item can only move to a Board at the same Level");
  }
  const state = stateOf(flow, item.id);
  const column = to.columns.find((c) => c.state === state);
  if (column === undefined) return invalid(`That Board has no Column for ${state}`);

  const moved = move(flow, item.id, column.id, false, stamp);
  return { ok: true, flow: moved.flow, history: moved.history };
}

export type Board = Flow["boards"][number];

/** The Board a Column belongs to. */
export function boardOfColumn(flow: Flow, columnId: ColumnId): Board | undefined {
  return flow.boards.find((b) => b.columns.some((c) => c.id === columnId));
}

/** Why `parentId` cannot parent a Work Item on `childBoard`; undefined if it can. */
function parentProblem(
  rights: Rights,
  flow: Flow,
  actor: MemberId,
  childBoard: Board,
  parentId: WorkItemId,
): Refusal | undefined {
  const parent = flow.workItems.find((w) => w.id === parentId);
  const parentBoard = flow.boards.find((b) => b.id === parent?.boardId);
  if (parent === undefined || parentBoard === undefined) return notFound("No such parent Work Item");
  if (parent.archived) return invalid("An Archived Work Item cannot be a parent");
  // You can only attach work to something you can already see.
  const canSee = permits(rights, actor, { kind: "view", organizationId: parentBoard.organizationId });
  if (!canSee.allowed) return { ok: false, reason: canSee.reason, refusal: canSee.refusal };
  const child = levelOf(rights, flow, childBoard);
  const above = levelOf(rights, flow, parentBoard);
  if (child === undefined || above === undefined) return invalid("No Level Scheme applies to this Board");
  if (child.schemeId !== above.schemeId) return invalid("A parent must use the same Level Scheme");
  if (above.index !== child.index - 1) return invalid("A parent must be at the Level directly above");
  return undefined;
}

/** The Level Scheme an Organization uses: the one defined by it or its nearest ancestor that defines one. */
export function levelSchemeOf(rights: Rights, flow: Flow, organizationId: OrganizationId): Flow["levelSchemes"][number] | undefined {
  let current: OrganizationId | null = organizationId;
  while (current !== null) {
    const scheme = flow.levelSchemes.find((s) => s.organizationId === current);
    if (scheme !== undefined) return scheme;
    current = rights.organizations.find((o) => o.id === current)?.parentId ?? null;
  }
  return undefined;
}

/** A Board's Level Scheme and its Level's position in it. */
export function levelOf(rights: Rights, flow: Flow, board: Board): { schemeId: string; index: number } | undefined {
  const scheme = levelSchemeOf(rights, flow, board.organizationId);
  const index = scheme?.levels.findIndex((l) => l.id === board.levelId) ?? -1;
  return scheme === undefined || index === -1 ? undefined : { schemeId: scheme.id, index };
}

export function stateOf(flow: Flow, workItemId: WorkItemId): State | undefined {
  const item = flow.workItems.find((w) => w.id === workItemId);
  const board = flow.boards.find((b) => b.id === item?.boardId);
  return board?.columns.find((c) => c.id === item?.columnId)?.state;
}

/** The Column's unarchived Work Items, top first: the first is the next to pull. */
export function workItemsIn(snapshot: { flow: Flow }, columnId: ColumnId): WorkItemId[] {
  return inOrder(snapshot.flow, columnId)
    .filter((w) => !w.archived)
    .map((w) => w.id);
}

/** Every Work Item in the Column (archived ones included), top first. */
export function inOrder(flow: Flow, columnId: ColumnId): Flow["workItems"] {
  return flow.workItems
    .filter((w) => w.columnId === columnId)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1));
}

/** A rank below everything currently in the Column. */
function bottomRank(flow: Flow, columnId: ColumnId): string {
  return rankBetween(inOrder(flow, columnId).at(-1)?.rank ?? null, null);
}

/**
 * A rank that places a Work Item (`placing`, ignored in the current order) just before `beforeId`,
 * or at the bottom when `beforeId` is null. Undefined if `beforeId` is not in the Column.
 */
function rankAt(flow: Flow, columnId: ColumnId, beforeId: WorkItemId | null, placing: WorkItemId): string | undefined {
  const others = inOrder(flow, columnId).filter((w) => w.id !== placing);
  if (beforeId === null) return rankBetween(others.at(-1)?.rank ?? null, null);
  const index = others.findIndex((w) => w.id === beforeId);
  if (index === -1) return undefined;
  return rankBetween(others[index - 1]?.rank ?? null, others[index]!.rank);
}

/** Every Work Item below this one, at any depth. */
export function descendantsOf(flow: Flow, workItemId: WorkItemId): WorkItemId[] {
  const children = flow.workItems.filter((w) => w.parentId === workItemId).map((w) => w.id);
  return [...children, ...children.flatMap((id) => descendantsOf(flow, id))];
}

export function parentOf(flow: Flow, workItemId: WorkItemId): WorkItemId | null | undefined {
  return flow.workItems.find((w) => w.id === workItemId)?.parentId;
}

export function columnOf(flow: Flow, workItemId: WorkItemId): ColumnId | undefined {
  return flow.workItems.find((w) => w.id === workItemId)?.columnId;
}

export type Change = { flow: Flow; history: FlowHistoryEntry[] };
const refused = (result: Change | Refusal): result is Refusal => "ok" in result;

/** Puts a Work Item in a Column (on whichever Board holds it), recording the move. */
export function move(
  flow: Flow,
  workItemId: WorkItemId,
  columnId: ColumnId,
  derived: boolean,
  stamp: Stamp,
  rank?: string,
): Change {
  const fromColumnId = columnOf(flow, workItemId);
  const fromBoardId = flow.workItems.find((w) => w.id === workItemId)?.boardId;
  const fromState = stateOf(flow, workItemId);
  const boardId = boardOfColumn(flow, columnId)?.id;
  const after: Flow = {
    ...flow,
    workItems: flow.workItems.map((w) =>
      w.id !== workItemId
        ? w
        : {
            ...w,
            columnId,
            boardId: boardId ?? w.boardId,
            // A Work Item arriving in another Column joins the bottom unless given a spot.
            rank: rank ?? (w.columnId === columnId ? w.rank : bottomRank(flow, columnId)),
          },
    ),
  };
  const toState = stateOf(after, workItemId);
  if (
    fromColumnId === undefined ||
    fromBoardId === undefined ||
    fromState === undefined ||
    toState === undefined ||
    boardId === undefined
  ) {
    return { flow: after, history: [] };
  }
  return {
    flow: after,
    history: [
      {
        ...stamp,
        kind: "workItemMoved",
        workItemId,
        derived,
        from: { boardId: fromBoardId, columnId: fromColumnId, state: fromState },
        to: { boardId, columnId, state: toState },
      },
    ],
  };
}

/** Re-derives the State of every ancestor of `workItemId`, nearest first. */
function rollUp(flow: Flow, workItemId: WorkItemId, stamp: Stamp): Change | Refusal {
  const parentId = flow.workItems.find((w) => w.id === workItemId)?.parentId ?? null;
  return parentId === null ? { flow, history: [] } : reDerive(flow, parentId, stamp);
}

/** Re-derives the State of `workItemId` and then each of its ancestors. */
function reDerive(flow: Flow, workItemId: WorkItemId, stamp: Stamp): Change | Refusal {
  let current: Change = { flow, history: [] };
  let parentId: WorkItemId | null = workItemId;
  while (parentId !== null) {
    const derived = derivedState(current.flow, parentId);
    if (derived !== undefined && derived !== stateOf(current.flow, parentId)) {
      const column = firstColumnFor(current.flow, parentId, derived);
      if (column === undefined) {
        return invalid(`The Board of Work Item ${parentId} has no Column for ${derived}`);
      }
      const moved = move(current.flow, parentId, column, true, stamp);
      current = { flow: moved.flow, history: [...current.history, ...moved.history] };
    }
    parentId = current.flow.workItems.find((w) => w.id === parentId)?.parentId ?? null;
  }
  return current;
}

/** The State implied by a Work Item's unarchived children, or undefined if it has none. */
function derivedState(flow: Flow, workItemId: WorkItemId): State | undefined {
  const states = flow.workItems
    .filter((w) => w.parentId === workItemId && !w.archived)
    .map((w) => stateOf(flow, w.id));
  if (states.length === 0) return undefined;
  if (states.every((s) => s === "Done")) return "Done";
  if (states.some((s) => s === "In Progress" || s === "Done")) return "In Progress";
  return "Not Started";
}

function firstColumnFor(flow: Flow, workItemId: WorkItemId, state: State): ColumnId | undefined {
  const item = flow.workItems.find((w) => w.id === workItemId);
  return flow.boards.find((b) => b.id === item?.boardId)?.columns.find((c) => c.state === state)?.id;
}

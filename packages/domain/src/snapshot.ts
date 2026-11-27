import { executeBoard, type BoardCommand, type BoardHistoryEntry } from "./boards.ts";
import { breachesBetween, type BreachHistoryEntry } from "./wip.ts";
import { executeFlow, levelOf, type Flow, type FlowCommand, type FlowHistoryEntry } from "./flow.ts";
import {
  executeRights,
  isWithin,
  type GrantId,
  type MemberId,
  type OrganizationId,
  type Rights,
  type RightsCommand,
  type Role,
} from "./rights.ts";

/** Everything the domain decides over: who may do what, and the work itself. */
export type Snapshot = { rights: Rights; flow: Flow };

export type Command = RightsCommand | FlowCommand | BoardCommand;

type Stamp = { at: Date; actor: MemberId };

export type RightsHistoryEntry = Stamp &
  (
    | { kind: "grantMade"; grantId: GrantId; memberId: MemberId; organizationId: OrganizationId; role: Role; delegable: boolean }
    | { kind: "grantRevoked"; grantId: GrantId; memberId: MemberId; organizationId: OrganizationId; role: Role; delegable: boolean }
    | { kind: "organizationCreated"; organizationId: OrganizationId; parentId: OrganizationId }
    | { kind: "organizationMoved"; organizationId: OrganizationId; from: OrganizationId; to: OrganizationId }
  );

/** One permanent record of a change (ADR 0002). */
export type HistoryEntry = FlowHistoryEntry | RightsHistoryEntry | BoardHistoryEntry | BreachHistoryEntry;

export type Outcome = { ok: true; snapshot: Snapshot; history: HistoryEntry[] } | { ok: false; reason: string };

const RIGHTS_COMMANDS = new Set<Command["kind"]>(["grant", "revoke", "createOrganization", "moveOrganization"]);
const isRightsCommand = (command: Command): command is RightsCommand => RIGHTS_COMMANDS.has(command.kind);
const BOARD_COMMANDS = new Set<Command["kind"]>(["createBoard", "addColumn", "renameColumn", "reorderColumns", "remapColumn", "removeColumn", "setWipLimit"]);
const isBoardCommand = (command: Command): command is BoardCommand => BOARD_COMMANDS.has(command.kind);

/** Applies one command, checking every rule that governs it, and returns the new Snapshot and its History. */
export function execute(snapshot: Snapshot, actor: MemberId, command: Command, at: Date): Outcome {
  const result = apply(snapshot, actor, command, at);
  if (!result.ok) return result;
  // Breaches are detected here, once, so that every possible cause is covered.
  const breaches = breachesBetween(snapshot.flow, result.snapshot.flow, { at, actor });
  return { ...result, history: [...result.history, ...breaches] };
}

function apply(snapshot: Snapshot, actor: MemberId, command: Command, at: Date): Outcome {
  if (isRightsCommand(command)) {
    const result = executeRights(snapshot.rights, actor, command);
    if (!result.ok) return result;
    if (command.kind === "moveOrganization") {
      const problem = strandedLinks(snapshot, result.rights, command.organizationId);
      if (problem !== undefined) return { ok: false, reason: problem };
    }
    return {
      ok: true,
      snapshot: { ...snapshot, rights: result.rights },
      history: rightsHistory(snapshot.rights, command, { at, actor }),
    };
  }
  if (isBoardCommand(command)) {
    const result = executeBoard(snapshot.rights, snapshot.flow, actor, command, at);
    if (!result.ok) return result;
    return { ok: true, snapshot: { ...snapshot, flow: result.flow }, history: result.history };
  }
  const result = executeFlow(snapshot.rights, snapshot.flow, actor, command, at);
  if (!result.ok) return result;
  return { ok: true, snapshot: { ...snapshot, flow: result.flow }, history: result.history };
}

/**
 * Why moving `movedId` (giving `after`) would leave Work Items linked across Level Schemes; undefined if it would not.
 * Roll-up only works within one Level Scheme, so a move may not change a Board's Level Scheme
 * while its Work Items have parents or children outside the moved subtree.
 */
function strandedLinks(snapshot: Snapshot, after: Rights, movedId: OrganizationId): string | undefined {
  const { flow } = snapshot;
  const inSubtree = (boardId: string) => {
    const board = flow.boards.find((b) => b.id === boardId);
    return board !== undefined && isWithin(after, board.organizationId, movedId);
  };
  for (const board of flow.boards.filter((b) => inSubtree(b.id))) {
    const schemeBefore = levelOf(snapshot.rights, flow, board)?.schemeId;
    const schemeAfter = levelOf(after, flow, board)?.schemeId;
    if (schemeBefore === schemeAfter) continue;
    for (const item of flow.workItems.filter((w) => w.boardId === board.id && !w.archived)) {
      const parent = flow.workItems.find((w) => w.id === item.parentId);
      const children = flow.workItems.filter((w) => w.parentId === item.id && !w.archived);
      if ((parent !== undefined && !inSubtree(parent.boardId)) || children.some((c) => !inSubtree(c.boardId))) {
        return `Moving this Organization would change the Level Scheme of Work Item ${item.id}, which is linked to Work Items outside it`;
      }
    }
  }
  return undefined;
}

/** The History of a rights command, described from the Rights before it was applied. */
function rightsHistory(before: Rights, command: RightsCommand, stamp: Stamp): RightsHistoryEntry[] {
  switch (command.kind) {
    case "grant": {
      const { grantId, memberId, organizationId, role, delegable } = command;
      return [{ ...stamp, kind: "grantMade", grantId, memberId, organizationId, role, delegable }];
    }
    case "revoke": {
      const grant = before.grants.find((g) => g.id === command.grantId);
      if (grant === undefined) return [];
      const { id, memberId, organizationId, role, delegable } = grant;
      return [{ ...stamp, kind: "grantRevoked", grantId: id, memberId, organizationId, role, delegable }];
    }
    case "createOrganization":
      return [{ ...stamp, kind: "organizationCreated", organizationId: command.organizationId, parentId: command.parentId }];
    case "moveOrganization": {
      const from = before.organizations.find((o) => o.id === command.organizationId)?.parentId;
      if (from === undefined || from === null) return [];
      return [{ ...stamp, kind: "organizationMoved", organizationId: command.organizationId, from, to: command.newParentId }];
    }
  }
}

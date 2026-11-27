import { conflict, forbidden, invalid, notFound, type Refusal } from "./refusal.ts";
import { executeBoard, type BoardCommand, type BoardHistoryEntry, type BoardOutcome } from "./boards.ts";
import { executeDependency, type DependencyCommand, type DependencyHistoryEntry, type DependencyOutcome } from "./dependencies.ts";
import type { InstallHistoryEntry } from "./install.ts";
import { executeLevel, type LevelCommand, type LevelHistoryEntry, type LevelOutcome } from "./levels.ts";
import { executeMember, type MemberCommand, type MemberHistoryEntry } from "./members.ts";
import { breachesBetween, type BreachHistoryEntry } from "./wip.ts";
import { executeFlow, levelOf, type Flow, type FlowCommand, type FlowHistoryEntry, type FlowOutcome, type Stamp } from "./flow.ts";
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

export type Command = RightsCommand | FlowCommand | BoardCommand | MemberCommand | DependencyCommand | LevelCommand;

export type RightsHistoryEntry = Stamp &
  (
    | { kind: "grantMade"; grantId: GrantId; memberId: MemberId; organizationId: OrganizationId; role: Role; delegable: boolean }
    | { kind: "grantRevoked"; grantId: GrantId; memberId: MemberId; organizationId: OrganizationId; role: Role; delegable: boolean }
    | { kind: "organizationCreated"; organizationId: OrganizationId; parentId: OrganizationId; name: string }
    | { kind: "organizationRenamed"; organizationId: OrganizationId; from: string; to: string }
    | { kind: "organizationMoved"; organizationId: OrganizationId; from: OrganizationId; to: OrganizationId }
    | { kind: "localAccountCreated"; memberId: MemberId; username: string }
    | { kind: "localAccountReset"; memberId: MemberId }
  );

/** One permanent record of a change (ADR 0002). */
export type HistoryEntry =
  | FlowHistoryEntry
  | RightsHistoryEntry
  | BoardHistoryEntry
  | BreachHistoryEntry
  | MemberHistoryEntry
  | DependencyHistoryEntry
  | InstallHistoryEntry
  | LevelHistoryEntry;

export type Outcome = { ok: true; snapshot: Snapshot; history: HistoryEntry[] } | Refusal;

/** Applies one command, checking every rule that governs it, and returns the new Snapshot and its History. */
export function execute(snapshot: Snapshot, actor: MemberId, command: Command, at: Date): Outcome {
  const result = apply(snapshot, actor, command, at);
  if (!result.ok || result.snapshot.flow === snapshot.flow) return result;
  // Breaches are detected here, once, so that every possible cause is covered.
  const breaches = breachesBetween(snapshot.flow, result.snapshot.flow, { at, actor });
  return { ...result, history: [...result.history, ...breaches] };
}

/** Routes a command to the module that owns it. A command kind with no case here fails to compile. */
function apply(snapshot: Snapshot, actor: MemberId, command: Command, at: Date): Outcome {
  switch (command.kind) {
    case "grant":
    case "revoke":
    case "createOrganization":
    case "moveOrganization":
    case "createLocalAccount":
    case "resetLocalAccount":
    case "renameOrganization":
      return applyRights(snapshot, actor, command, at);
    case "defineLevelScheme":
    case "renameLevel":
    case "addLevel":
      return withFlow(snapshot, executeLevel(snapshot.rights, snapshot.flow, { at, actor }, command));
    case "addDependency":
    case "removeDependency":
      return withFlow(snapshot, executeDependency(snapshot, { at, actor }, command));
    case "offboardMember":
    case "disableLocalAccount": {
      const result = executeMember(snapshot.rights, snapshot.flow, { at, actor }, command);
      return result.ok ? { ok: true, snapshot: { rights: result.rights, flow: result.flow }, history: result.history } : result;
    }
    case "createBoard":
    case "addColumn":
    case "renameColumn":
    case "reorderColumns":
    case "remapColumn":
    case "removeColumn":
    case "setWipLimit":
      return withFlow(snapshot, executeBoard(snapshot.rights, snapshot.flow, actor, command, at));
    case "moveWorkItem":
    case "addWorkItem":
    case "reparentWorkItem":
    case "archiveWorkItem":
    case "moveWorkItemToBoard":
    case "reorderWorkItem":
    case "editWorkItem":
    case "addOwner":
    case "removeOwner":
      return withFlow(snapshot, executeFlow(snapshot.rights, snapshot.flow, actor, command, at));
  }
}

function applyRights(snapshot: Snapshot, actor: MemberId, command: RightsCommand, at: Date): Outcome {
  const result = executeRights(snapshot.rights, actor, command);
  if (!result.ok) return result;
  if (command.kind === "moveOrganization") {
    const problem = strandedLinks(snapshot, result.rights, command.organizationId);
    if (problem !== undefined) return invalid(problem);
  }
  return {
    ok: true,
    snapshot: { ...snapshot, rights: result.rights },
    history: rightsHistory(snapshot.rights, command, { at, actor }),
  };
}

function withFlow(snapshot: Snapshot, result: BoardOutcome | FlowOutcome | DependencyOutcome | LevelOutcome): Outcome {
  return result.ok ? { ok: true, snapshot: { ...snapshot, flow: result.flow }, history: result.history } : result;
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
    case "createLocalAccount": {
      const { grantId, memberId, username, organizationId, role, delegable } = command;
      return [
        { ...stamp, kind: "localAccountCreated", memberId, username },
        { ...stamp, kind: "grantMade", grantId, memberId, organizationId, role, delegable },
      ];
    }
    case "resetLocalAccount":
      return [{ ...stamp, kind: "localAccountReset", memberId: command.memberId }];
    case "revoke": {
      const grant = before.grants.find((g) => g.id === command.grantId);
      if (grant === undefined) return [];
      const { id, memberId, organizationId, role, delegable } = grant;
      return [{ ...stamp, kind: "grantRevoked", grantId: id, memberId, organizationId, role, delegable }];
    }
    case "createOrganization":
      return [{ ...stamp, kind: "organizationCreated", organizationId: command.organizationId, parentId: command.parentId, name: command.name.trim() }];
    case "renameOrganization": {
      const from = before.organizations.find((o) => o.id === command.organizationId)?.name ?? "";
      return [{ ...stamp, kind: "organizationRenamed", organizationId: command.organizationId, from, to: command.name.trim() }];
    }
    case "moveOrganization": {
      const from = before.organizations.find((o) => o.id === command.organizationId)?.parentId;
      if (from === undefined || from === null) return [];
      return [{ ...stamp, kind: "organizationMoved", organizationId: command.organizationId, from, to: command.newParentId }];
    }
  }
}

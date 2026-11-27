import { executeFlow, levelOf, type Flow, type FlowCommand, type HistoryEntry } from "./flow.ts";
import { executeRights, isWithin, type MemberId, type OrganizationId, type Rights, type RightsCommand } from "./rights.ts";

/** Everything the domain decides over: who may do what, and the work itself. */
export type Snapshot = { rights: Rights; flow: Flow };

export type Command = RightsCommand | FlowCommand;

export type Outcome = { ok: true; snapshot: Snapshot; history: HistoryEntry[] } | { ok: false; reason: string };

const RIGHTS_COMMANDS = new Set<Command["kind"]>(["grant", "revoke", "createOrganization", "moveOrganization"]);
const isRightsCommand = (command: Command): command is RightsCommand => RIGHTS_COMMANDS.has(command.kind);

/** Applies one command, checking every rule that governs it, and returns the new Snapshot and its History. */
export function execute(snapshot: Snapshot, actor: MemberId, command: Command, at: Date): Outcome {
  if (isRightsCommand(command)) {
    const result = executeRights(snapshot.rights, actor, command);
    if (!result.ok) return result;
    if (command.kind === "moveOrganization") {
      const problem = strandedLinks(snapshot, result.rights, command.organizationId);
      if (problem !== undefined) return { ok: false, reason: problem };
    }
    return { ok: true, snapshot: { ...snapshot, rights: result.rights }, history: [] };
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

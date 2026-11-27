import type { WorkItemId } from "./flow.ts";
import { permits, type MemberId } from "./rights.ts";
import type { Snapshot } from "./snapshot.ts";

export type Visibility = "full" | "summary" | "none";

/** How much of a Work Item a Member may see. */
export function visibilityOf(snapshot: Snapshot, member: MemberId, workItemId: WorkItemId): Visibility {
  if (seesFully(snapshot, member, workItemId)) return "full";
  // Up and down the chain at any depth, never sideways (to an ancestor's other children).
  const linked = [...ancestorsOf(snapshot, workItemId), ...descendantsOf(snapshot, workItemId)];
  return linked.some((id) => seesFully(snapshot, member, id)) ? "summary" : "none";
}

function ancestorsOf(snapshot: Snapshot, workItemId: WorkItemId): WorkItemId[] {
  const ancestors: WorkItemId[] = [];
  let parentId = snapshot.flow.workItems.find((w) => w.id === workItemId)?.parentId ?? null;
  while (parentId !== null) {
    ancestors.push(parentId);
    parentId = snapshot.flow.workItems.find((w) => w.id === parentId)?.parentId ?? null;
  }
  return ancestors;
}

function descendantsOf(snapshot: Snapshot, workItemId: WorkItemId): WorkItemId[] {
  const children = snapshot.flow.workItems.filter((w) => w.parentId === workItemId).map((w) => w.id);
  return [...children, ...children.flatMap((id) => descendantsOf(snapshot, id))];
}

function seesFully(snapshot: Snapshot, member: MemberId, workItemId: WorkItemId): boolean {
  const item = snapshot.flow.workItems.find((w) => w.id === workItemId);
  const board = snapshot.flow.boards.find((b) => b.id === item?.boardId);
  if (board === undefined) return false;
  return permits(snapshot.rights, member, { kind: "view", organizationId: board.organizationId }).allowed;
}

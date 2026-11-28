import { ROLES, type Organization, type Role, type Session } from "./api.ts";

/**
 * The highest Role a Member holds over an Organization, counting Grants on it and on its ancestors. Used only
 * to decide which controls to show; the server decides what is allowed.
 */
export function roleOver(organizations: Organization[], organizationId: string): Role | undefined {
  const byId = new Map(organizations.map((o) => [o.id, o]));
  let best = -1;
  for (let o = byId.get(organizationId); o !== undefined; o = o.parentId === null ? undefined : byId.get(o.parentId)) {
    for (const g of o.myGrants) best = Math.max(best, ROLES.indexOf(g.role));
  }
  return ROLES[best];
}

export type Can = { contribute: boolean; manageBoards: boolean; administer: boolean; grant: boolean };

export function canIn(session: Session, organizations: Organization[], organizationId: string): Can {
  if (session.systemAdministrator) return { contribute: true, manageBoards: true, administer: true, grant: true };
  const role = roleOver(organizations, organizationId);
  const atLeast = (wanted: Role) => role !== undefined && ROLES.indexOf(role) >= ROLES.indexOf(wanted);
  const byId = new Map(organizations.map((o) => [o.id, o]));
  let delegable = false;
  for (let o = byId.get(organizationId); o !== undefined; o = o.parentId === null ? undefined : byId.get(o.parentId)) {
    if (o.myGrants.some((g) => g.delegable)) delegable = true;
  }
  return { contribute: atLeast("Contributor"), manageBoards: atLeast("Board Manager"), administer: atLeast("Organization Administrator"), grant: delegable };
}

import { levelSchemeOf, permits, type MemberId } from "@kantban/domain";
import { pathsOf, readFlow, readRights, type Queryable } from "../db/store.ts";

export type OrganizationView = {
  id: string;
  parentId: string | null;
  name: string;
  /** The Levels its Boards use, inherited from the nearest Organization that defines a Level Scheme. */
  levels: { id: string; name: string }[];
  definesLevelScheme: boolean;
  boards: { id: string; name: string; levelId: string }[];
  /** The viewing Member's own Grants on this Organization. */
  myGrants: { id: string; role: string; delegable: boolean }[];
};

/** The Organizations a Member can see, from the top down, with their Levels, Boards and the Member's Grants. */
export async function loadOrganizationTree(db: Queryable, member: MemberId): Promise<OrganizationView[]> {
  const rights = await readRights(db);
  const flow = await readFlow(db, { boards: "all", workItems: [], dependencies: [] });
  const paths = pathsOf(rights.organizations);
  return rights.organizations
    .filter((o) => permits(rights, member, { kind: "view", organizationId: o.id }).allowed)
    .sort((a, b) => (paths.get(a.id)! < paths.get(b.id)! ? -1 : 1))
    .map((o) => ({
      id: o.id,
      parentId: o.parentId,
      name: o.name,
      levels: levelSchemeOf(rights, flow, o.id)?.levels ?? [],
      definesLevelScheme: flow.levelSchemes.some((s) => s.organizationId === o.id),
      boards: flow.boards.filter((b) => b.organizationId === o.id).map((b) => ({ id: b.id, name: b.name, levelId: b.levelId })),
      myGrants: rights.grants
        .filter((g) => g.memberId === member && g.organizationId === o.id)
        .map((g) => ({ id: g.id, role: g.role, delegable: g.delegable })),
    }));
}

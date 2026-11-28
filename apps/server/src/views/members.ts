import { permits, SYSTEM, type MemberId } from "@kantban/domain";
import { readRights, type Queryable } from "../db/store.ts";

/** What each Member is called: the name shown wherever a Member is mentioned. kantban itself is "kantban". */
export async function memberNames(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>(ids.includes(SYSTEM) ? [[SYSTEM, "kantban"]] : []);
  const wanted = [...new Set(ids)].filter((id) => id !== SYSTEM);
  if (wanted.length === 0) return names;
  for (const a of await db.selectFrom("local_accounts").select(["member_id", "username"]).where("member_id", "in", wanted).execute()) {
    names.set(a.member_id, a.username);
  }
  // Someone known to the identity provider goes by the name it gives, or by their email until they first sign in.
  for (const i of await db.selectFrom("oidc_identities").select(["member_id", "name", "email"]).where("member_id", "in", wanted).execute()) {
    const name = i.name ?? i.email;
    if (name !== null) names.set(i.member_id, name);
  }
  return names;
}

/** A Member as shown to others: an unknown Member is shown by identity. */
export const named = (names: Map<string, string>, id: string) => ({ id, name: names.get(id) ?? id });

export type ListedMember = {
  id: string;
  name: string;
  systemAdministrator: boolean;
  /** Whether their Local Account is disabled; null if they have none. */
  disabled: boolean | null;
  /** Their Local Account's username; null if they have none. */
  username: string | null;
  /** Their Grants on Organizations the viewer can see. */
  grants: { id: string; organizationId: string; role: string; delegable: boolean }[];
};

/**
 * The Members someone may know of, by name: those holding a Grant on an Organization they can see, with those
 * Grants. A System Administrator sees everyone, System Administrators and Members without Grants included.
 */
export async function loadDirectory(db: Queryable, viewer: MemberId): Promise<ListedMember[]> {
  const rights = await readRights(db);
  const everyone = rights.systemAdministrators.includes(viewer);
  const visible = rights.grants.filter((g) => permits(rights, viewer, { kind: "view", organizationId: g.organizationId }).allowed);
  const ids = new Set(visible.map((g) => g.memberId));
  if (everyone) {
    const identities = await db.selectFrom("oidc_identities").select("member_id").execute();
    for (const id of [...rights.systemAdministrators, ...rights.accounts.map((a) => a.memberId), ...identities.map((i) => i.member_id)]) ids.add(id);
  }
  const names = await memberNames(db, [...ids]);
  return [...ids]
    .map((id) => ({
      ...named(names, id),
      systemAdministrator: rights.systemAdministrators.includes(id),
      disabled: rights.accounts.find((a) => a.memberId === id)?.disabled ?? null,
      username: rights.accounts.find((a) => a.memberId === id)?.username ?? null,
      grants: visible.filter((g) => g.memberId === id).map((g) => ({ id: g.id, organizationId: g.organizationId, role: g.role, delegable: g.delegable })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

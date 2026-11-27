import { SYSTEM, type MemberId, type OrganizationId } from "./rights.ts";
import type { Snapshot } from "./snapshot.ts";

export type InstallHistoryEntry = {
  at: Date;
  actor: MemberId;
  kind: "installed";
  rootOrganizationId: OrganizationId;
  administratorId: MemberId;
  username: string;
};

/** A brand-new enterprise: a Root Organization and one System Administrator with a Local Account. */
export function install(
  { rootOrganizationId, administrator }: { rootOrganizationId: OrganizationId; administrator: { memberId: MemberId; username: string } },
  at: Date,
): { snapshot: Snapshot; history: InstallHistoryEntry[] } {
  return {
    snapshot: {
      rights: {
        organizations: [{ id: rootOrganizationId, parentId: null }],
        grants: [],
        systemAdministrators: [administrator.memberId],
        accounts: [administrator],
      },
      flow: { levelSchemes: [], boards: [], workItems: [], dependencies: [] },
    },
    history: [
      {
        at,
        actor: SYSTEM,
        kind: "installed",
        rootOrganizationId,
        administratorId: administrator.memberId,
        username: administrator.username,
      },
    ],
  };
}

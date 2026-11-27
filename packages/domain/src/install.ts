import { SYSTEM, isValidUsername, type MemberId, type OrganizationId } from "./rights.ts";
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
  {
    rootOrganizationId,
    rootName = "Enterprise",
    administrator,
  }: { rootOrganizationId: OrganizationId; rootName?: string; administrator: { memberId: MemberId; username: string } },
  at: Date,
): { snapshot: Snapshot; history: InstallHistoryEntry[] } {
  if (!isValidUsername(administrator.username)) {
    throw new Error(`"${administrator.username}" is not a valid username: use only letters, digits, dots, underscores and hyphens`);
  }
  return {
    snapshot: {
      rights: {
        organizations: [{ id: rootOrganizationId, parentId: null, name: rootName }],
        grants: [],
        systemAdministrators: [administrator.memberId],
        accounts: [{ ...administrator, disabled: false }],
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

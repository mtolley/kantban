import { stateOf, type Flow, type FlowHistoryEntry, type Stamp } from "./flow.ts";
import { SYSTEM, type MemberId, type Rights } from "./rights.ts";

export type MemberCommand = {
  kind: "offboardMember";
  memberId: MemberId;
  /** What prompted it, e.g. "Disabled in the identity provider". */
  trigger: string;
};

export type MemberHistoryEntry = Stamp & { kind: "memberOffboarded"; memberId: MemberId; trigger: string };

type GrantRevoked = Stamp & {
  kind: "grantRevoked";
  grantId: string;
  memberId: MemberId;
  organizationId: string;
  role: Rights["grants"][number]["role"];
  delegable: boolean;
};

export type MemberOutcome =
  | { ok: true; rights: Rights; flow: Flow; history: (MemberHistoryEntry | GrantRevoked | FlowHistoryEntry)[] }
  | { ok: false; reason: string };

/**
 * Offboards a leaver: revokes all their Grants and removes them as Owner of every Work Item not yet Done.
 * Only kantban itself (SYSTEM) or a System Administrator may do this.
 */
export function offboardMember(rights: Rights, flow: Flow, stamp: Stamp, command: MemberCommand): MemberOutcome {
  if (stamp.actor !== SYSTEM && !rights.systemAdministrators.includes(stamp.actor)) {
    return { ok: false, reason: "Only kantban itself or a System Administrator can offboard a Member" };
  }
  const { memberId } = command;
  const revoked = rights.grants.filter((g) => g.memberId === memberId);
  const unfinished = flow.workItems.filter((w) => w.owners.includes(memberId) && stateOf(flow, w.id) !== "Done");

  return {
    ok: true,
    rights: { ...rights, grants: rights.grants.filter((g) => g.memberId !== memberId) },
    flow: {
      ...flow,
      workItems: flow.workItems.map((w) =>
        unfinished.includes(w) ? { ...w, owners: w.owners.filter((m) => m !== memberId) } : w,
      ),
    },
    history: [
      { ...stamp, kind: "memberOffboarded", memberId, trigger: command.trigger },
      ...revoked.map(
        (g): GrantRevoked => ({
          ...stamp,
          kind: "grantRevoked",
          grantId: g.id,
          memberId,
          organizationId: g.organizationId,
          role: g.role,
          delegable: g.delegable,
        }),
      ),
      ...unfinished.map((w): FlowHistoryEntry => ({ ...stamp, kind: "ownerRemoved", workItemId: w.id, memberId })),
    ],
  };
}

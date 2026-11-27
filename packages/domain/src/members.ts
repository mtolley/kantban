import { conflict, forbidden, invalid, notFound, type Refusal } from "./refusal.ts";
import { stateOf, type Flow, type FlowHistoryEntry, type Stamp } from "./flow.ts";
import { SYSTEM, permits, type MemberId, type Rights } from "./rights.ts";

export type MemberCommand =
  | {
      kind: "offboardMember";
      memberId: MemberId;
      /** What prompted it, e.g. "Disabled in the identity provider". */
      trigger: string;
    }
  /** Disables a Local Account, offboarding its Member. Allowed to whoever may reset the account (ADR 0005). */
  | { kind: "disableLocalAccount"; memberId: MemberId };

export type MemberHistoryEntry = Stamp &
  ({ kind: "memberOffboarded"; memberId: MemberId; trigger: string } | { kind: "localAccountDisabled"; memberId: MemberId });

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
  | Refusal;

export function executeMember(rights: Rights, flow: Flow, stamp: Stamp, command: MemberCommand): MemberOutcome {
  const { memberId } = command;
  if (command.kind === "offboardMember") {
    if (stamp.actor !== SYSTEM && !rights.systemAdministrators.includes(stamp.actor)) {
      return forbidden("Only kantban itself or a System Administrator can offboard a Member");
    }
    const offboarded = offboard(rights, flow, memberId, stamp);
    return { ok: true, ...offboarded, history: [{ ...stamp, kind: "memberOffboarded", memberId, trigger: command.trigger }, ...offboarded.history] };
  }

  const account = rights.accounts.find((a) => a.memberId === memberId);
  if (account === undefined) return notFound("That Member has no Local Account");
  if (account.disabled) return conflict("That Local Account is already disabled");
  if (memberId === stamp.actor) return forbidden("You cannot disable your own Local Account");
  const decision = permits(rights, stamp.actor, { kind: "resetLocalAccount", memberId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  // The System Administrators' Local Accounts are the way in when everything else fails (ADR 0005): keep one.
  const working = (id: MemberId) => rights.accounts.some((a) => a.memberId === id && !a.disabled);
  if (rights.systemAdministrators.includes(memberId) && rights.systemAdministrators.filter(working).length <= 1) {
    return forbidden("This is the last System Administrator with a working Local Account");
  }
  const disabled = { ...rights, accounts: rights.accounts.map((a) => (a.memberId === memberId ? { ...a, disabled: true } : a)) };
  const offboarded = offboard(disabled, flow, memberId, stamp);
  return { ok: true, ...offboarded, history: [{ ...stamp, kind: "localAccountDisabled", memberId }, ...offboarded.history] };
}

/** A leaver's effects: all their Grants revoked, and no longer Owner of any Work Item not yet Done. */
function offboard(rights: Rights, flow: Flow, memberId: MemberId, stamp: Stamp) {
  const revoked = rights.grants.filter((g) => g.memberId === memberId);
  const unfinished = flow.workItems.filter((w) => w.owners.includes(memberId) && stateOf(flow, w.id) !== "Done");
  return {
    rights: { ...rights, grants: rights.grants.filter((g) => g.memberId !== memberId) },
    flow: {
      ...flow,
      workItems: flow.workItems.map((w) => (unfinished.includes(w) ? { ...w, owners: w.owners.filter((m) => m !== memberId) } : w)),
    },
    history: [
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

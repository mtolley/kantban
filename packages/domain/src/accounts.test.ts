import { describe, expect, test } from "vitest";
import { SYSTEM, execute, permits, type Command, type Snapshot } from "./index.ts";

// Root ── Medical ── MRI. Dana is a Delegable Organization Administrator of MRI; Olga of Root.
const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "medical", parentId: "root", name: "medical" },
      { id: "mri", parentId: "medical", name: "mri" },
    ],
    grants: [
      { id: "g-dana", memberId: "dana", organizationId: "mri", role: "Organization Administrator", delegable: true },
      { id: "g-olga", memberId: "olga", organizationId: "root", role: "Organization Administrator", delegable: true },
    ],
    systemAdministrators: ["sam"],
    accounts: [
      { memberId: "dana", username: "dana", disabled: false },
      { memberId: "olga", username: "olga", disabled: false },
      { memberId: "sam", username: "Sam.Admin", disabled: false },
    ],
  },
  flow: { levelSchemes: [], boards: [], workItems: [], dependencies: [] },
};
const at = new Date("2026-12-01T09:00:00Z");
const create = (over: Partial<Extract<Command, { kind: "createLocalAccount" }>> = {}): Command => ({
  kind: "createLocalAccount",
  memberId: "m-ed",
  username: "ed",
  grantId: "g-ed",
  organizationId: "mri",
  role: "Contributor",
  delegable: false,
  ...over,
});

describe("Creating Local Accounts", () => {
  test("an administrator creates a Local Account together with its first Grant", () => {
    const result = execute(start, "dana", create(), at);
    if (!result.ok) throw new Error(result.reason);
    expect([
      result.snapshot.rights.accounts.find((a) => a.memberId === "m-ed"),
      permits(result.snapshot.rights, "m-ed", { kind: "contribute", organizationId: "mri" }),
    ]).toEqual([{ memberId: "m-ed", username: "ed", disabled: false }, { allowed: true }]);
  });

  test("the first Grant follows the rules of any Grant: within scope, no escalation, Delegable", () => {
    expect([
      execute(start, "dana", create({ organizationId: "medical" }), at).ok,
      execute(start, "dana", create({ role: "Organization Administrator", delegable: true }), at).ok,
      execute(start, "m-nobody", create(), at).ok,
    ]).toEqual([false, true, false]);
  });

  test("usernames are unique regardless of case", () => {
    expect(execute(start, "olga", create({ username: "sam.admin" }), at)).toMatchObject({ ok: false, reason: expect.stringMatching(/username/) });
  });

  test("usernames use only letters, digits, dots, underscores and hyphens", () => {
    expect([create({ username: "ed smith" }), create({ username: "" }), create({ username: "ed.smith-2_x" })].map((c) => execute(start, "olga", c, at).ok)).toEqual([
      false,
      false,
      true,
    ]);
  });

  test("a Member has at most one Local Account, and kantban itself has none", () => {
    expect([execute(start, "olga", create({ memberId: "dana", username: "dana2" }), at).ok, execute(start, "olga", create({ memberId: SYSTEM }), at).ok]).toEqual([
      false,
      false,
    ]);
  });

  test("creating a Local Account is recorded without any secret", () => {
    expect(execute(start, "dana", create(), at)).toMatchObject({
      ok: true,
      history: [
        { kind: "localAccountCreated", memberId: "m-ed", username: "ed" },
        { kind: "grantMade", grantId: "g-ed", memberId: "m-ed", organizationId: "mri", role: "Contributor" },
      ],
    });
  });
});

describe("Resetting Local Accounts", () => {
  const withEd = (() => {
    const r = execute(start, "olga", create({ organizationId: "medical", role: "Organization Administrator" }), at);
    if (!r.ok) throw new Error(r.reason);
    return r.snapshot;
  })();

  test("the reset rule decides who may reset an account, and the reset is recorded", () => {
    expect([execute(withEd, "dana", { kind: "resetLocalAccount", memberId: "m-ed" }, at), execute(withEd, "olga", { kind: "resetLocalAccount", memberId: "m-ed" }, at)]).toMatchObject([
      { ok: false },
      { ok: true, history: [{ kind: "localAccountReset", memberId: "m-ed" }] },
    ]);
  });

  test("only a Member with a Local Account can be reset", () => {
    expect(execute(withEd, "sam", { kind: "resetLocalAccount", memberId: "m-nobody" }, at)).toMatchObject({ ok: false });
  });
});

describe("Roles must be real", () => {
  test("a Grant with a role that does not exist is refused, even to a System Administrator", () => {
    expect([
      execute(start, "sam", { kind: "grant", grantId: "g-x", memberId: "dana", organizationId: "mri", role: "Superuser" as never, delegable: false }, at),
      execute(start, "olga", create({ role: "Superuser" as never }), at),
    ]).toMatchObject([{ ok: false, reason: expect.stringMatching(/role/i) }, { ok: false, reason: expect.stringMatching(/role/i) }]);
  });
});

describe("Disabling Local Accounts", () => {
  const withEd = (() => {
    const r = execute(start, "olga", create({ organizationId: "medical", role: "Organization Administrator" }), at);
    if (!r.ok) throw new Error(r.reason);
    return r.snapshot;
  })();
  const disable = (memberId: string): Command => ({ kind: "disableLocalAccount", memberId });

  test("anyone who may reset an account may disable it, which offboards its Member", () => {
    const result = execute(withEd, "olga", disable("m-ed"), at);
    if (!result.ok) throw new Error(result.reason);
    expect([
      result.snapshot.rights.accounts.find((a) => a.memberId === "m-ed")?.disabled,
      permits(result.snapshot.rights, "m-ed", { kind: "view", organizationId: "mri" }).allowed,
      result.history.map((h) => h.kind),
    ]).toEqual([true, false, ["localAccountDisabled", "grantRevoked"]]);
  });

  test("whoever may not reset an account may not disable it either", () => {
    expect(execute(withEd, "dana", disable("m-ed"), at)).toMatchObject({ ok: false });
  });

  test("nobody can disable their own account", () => {
    const twoAdmins: Snapshot = {
      ...start,
      rights: { ...start.rights, systemAdministrators: ["sam", "sue"], accounts: [...start.rights.accounts, { memberId: "sue", username: "sue", disabled: false }] },
    };
    expect(execute(twoAdmins, "sam", disable("sam"), at)).toMatchObject({ ok: false, reason: expect.stringMatching(/own/) });
  });

  test("the last enabled System Administrator cannot be disabled", () => {
    const twoAdmins: Snapshot = {
      ...start,
      rights: {
        ...start.rights,
        systemAdministrators: ["sam", "sue"],
        accounts: [...start.rights.accounts, { memberId: "sue", username: "sue", disabled: false }],
      },
    };
    const sueDisabled = execute(twoAdmins, "sam", disable("sue"), at);
    if (!sueDisabled.ok) throw new Error(sueDisabled.reason);
    const withThird: Snapshot = {
      ...sueDisabled.snapshot,
      rights: { ...sueDisabled.snapshot.rights, systemAdministrators: [...sueDisabled.snapshot.rights.systemAdministrators, "tom"] },
    };
    // Tom has no Local Account and Sue is disabled: Sam is the last enabled System Administrator.
    expect(execute(withThird, "tom", disable("sam"), at)).toMatchObject({ ok: false, reason: expect.stringMatching(/last/) });
  });

  test("a disabled account cannot be disabled again", () => {
    const once = execute(withEd, "olga", disable("m-ed"), at);
    if (!once.ok) throw new Error(once.reason);
    expect(execute(once.snapshot, "olga", disable("m-ed"), at)).toMatchObject({ ok: false });
  });
});

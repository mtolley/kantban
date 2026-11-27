import { describe, expect, test } from "vitest";
import { SYSTEM, execute, permits, type Command, type Snapshot } from "./index.ts";

// Root ── Medical ── MRI. Dana is a Delegable Organization Administrator of MRI; Olga of Root.
const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null },
      { id: "medical", parentId: "root" },
      { id: "mri", parentId: "medical" },
    ],
    grants: [
      { id: "g-dana", memberId: "dana", organizationId: "mri", role: "Organization Administrator", delegable: true },
      { id: "g-olga", memberId: "olga", organizationId: "root", role: "Organization Administrator", delegable: true },
    ],
    systemAdministrators: ["sam"],
    accounts: [
      { memberId: "dana", username: "dana" },
      { memberId: "olga", username: "olga" },
      { memberId: "sam", username: "Sam.Admin" },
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
    ]).toEqual([{ memberId: "m-ed", username: "ed" }, { allowed: true }]);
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

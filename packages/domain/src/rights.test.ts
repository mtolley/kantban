import { describe, expect, test } from "vitest";
import { execute, permits, type Command, type Rights, type Role } from "./index.ts";

const noWork = { levelSchemes: [], boards: [], workItems: [], dependencies: [] };
const at = new Date("2026-12-01T09:00:00Z");
/** Executes a command against these Rights, with no Work Items involved. */
const executeAs = (rights: Rights, actor: string, command: Command) => execute({ rights, flow: noWork }, actor, command, at);

// Root
// ├── Medical
// │   ├── MRI
// │   └── CT
// └── Finance
const organizations: Rights["organizations"] = [
  { id: "root", parentId: null, name: "root" },
  { id: "medical", parentId: "root", name: "medical" },
  { id: "mri", parentId: "medical", name: "mri" },
  { id: "ct", parentId: "medical", name: "ct" },
  { id: "finance", parentId: "root", name: "finance" },
];

describe("Grant scope", () => {
  test("a Grant on an Organization lets its holder view a descendant", () => {
    const rights: Rights = {
      organizations,
      grants: [
        { id: "g1", memberId: "alice", organizationId: "medical", role: "Viewer", delegable: false },
      ],
      systemAdministrators: [],
      accounts: [],
    };

    expect(permits(rights, "alice", { kind: "view", organizationId: "mri" })).toEqual({ allowed: true });
  });

  const bobViewsMri: Rights = {
    organizations,
    grants: [{ id: "g1", memberId: "bob", organizationId: "mri", role: "Viewer", delegable: false }],
    systemAdministrators: [],
    accounts: [],
  };

  test("a Grant does not reach a sibling Organization", () => {
    expect(permits(bobViewsMri, "bob", { kind: "view", organizationId: "ct" })).toMatchObject({ allowed: false });
  });

  test("a Grant does not reach a parent Organization", () => {
    expect(permits(bobViewsMri, "bob", { kind: "view", organizationId: "medical" })).toMatchObject({ allowed: false });
  });

  test("a Member with no Grants cannot view anything", () => {
    expect(permits(bobViewsMri, "carol", { kind: "view", organizationId: "mri" })).toMatchObject({ allowed: false });
  });
});

describe("Roles", () => {
  const rightsWith = (role: Role): Rights => ({
    organizations,
    grants: [{ id: "g1", memberId: "dana", organizationId: "medical", role, delegable: false }],
    systemAdministrators: [],
    accounts: [],
  });
  const contributeToMri = { kind: "contribute", organizationId: "mri" } as const;

  test("a Viewer cannot contribute", () => {
    expect(permits(rightsWith("Viewer"), "dana", contributeToMri)).toMatchObject({ allowed: false });
  });

  test("a Contributor can contribute", () => {
    expect(permits(rightsWith("Contributor"), "dana", contributeToMri)).toEqual({ allowed: true });
  });

  test("a higher Role includes the rights of lower ones", () => {
    expect(permits(rightsWith("Board Manager"), "dana", contributeToMri)).toEqual({ allowed: true });
  });
});

describe("System Administrators", () => {
  test("a System Administrator can act in any Organization without holding a Grant", () => {
    const rights: Rights = { organizations, grants: [], systemAdministrators: ["sam"], accounts: [] };
    expect(permits(rights, "sam", { kind: "contribute", organizationId: "finance" })).toEqual({ allowed: true });
  });
});

describe("Making Grants", () => {
  const alice = (delegable: boolean): Rights => ({
    organizations,
    grants: [{ id: "g1", memberId: "alice", organizationId: "medical", role: "Organization Administrator", delegable }],
    systemAdministrators: [],
    accounts: [],
  });
  const makeBobMriAdmin = {
    kind: "grant",
    memberId: "bob",
    organizationId: "mri",
    role: "Organization Administrator",
    delegable: true,
  } as const;

  test("an Organization Administrator without Delegable cannot make Grants", () => {
    expect(permits(alice(false), "alice", makeBobMriAdmin)).toMatchObject({ allowed: false });
  });

  test("a Delegable Organization Administrator can make another Delegable administrator lower in the tree", () => {
    expect(permits(alice(true), "alice", makeBobMriAdmin)).toEqual({ allowed: true });
  });
});

describe("No escalation", () => {
  test("a Delegable Board Manager cannot grant Organization Administrator", () => {
    const rights: Rights = {
      organizations,
      grants: [{ id: "g1", memberId: "dana", organizationId: "mri", role: "Board Manager", delegable: true }],
      systemAdministrators: [],
      accounts: [],
    };
    expect(
      permits(rights, "dana", { kind: "grant", memberId: "ed", organizationId: "mri", role: "Organization Administrator", delegable: false }),
    ).toMatchObject({ allowed: false });
  });

  test("a Delegable Grant cannot be used to grant outside its scope", () => {
    const rights: Rights = {
      organizations,
      grants: [{ id: "g1", memberId: "dana", organizationId: "mri", role: "Organization Administrator", delegable: true }],
      systemAdministrators: [],
      accounts: [],
    };
    expect(
      permits(rights, "dana", { kind: "grant", memberId: "ed", organizationId: "medical", role: "Viewer", delegable: false }),
    ).toMatchObject({ allowed: false });
  });

  test("scope from one Grant and Role from another cannot be combined", () => {
    // Dana is a Delegable Viewer across Medical, and a Delegable Organization Administrator of MRI only.
    const rights: Rights = {
      organizations,
      grants: [
        { id: "g1", memberId: "dana", organizationId: "medical", role: "Viewer", delegable: true },
        { id: "g2", memberId: "dana", organizationId: "mri", role: "Organization Administrator", delegable: true },
      ],
      systemAdministrators: [],
      accounts: [],
    };
    expect(
      permits(rights, "dana", { kind: "grant", memberId: "ed", organizationId: "ct", role: "Organization Administrator", delegable: false }),
    ).toMatchObject({ allowed: false });
  });
});

/** Runs commands in order, failing the test if any is refused. */
function run(rights: Rights, ...steps: [actor: string, command: Command][]): Rights {
  return steps.reduce((current, [actor, command]) => {
    const result = executeAs(current, actor, command);
    if (!result.ok) throw new Error(`${actor} was refused ${command.kind}: ${result.reason}`);
    return result.snapshot.rights;
  }, rights);
}

describe("Revoking Grants", () => {
  test("revoking a Grant does not revoke the Grants its holder made", () => {
    const start: Rights = {
      organizations,
      grants: [{ id: "g-alice", memberId: "alice", organizationId: "medical", role: "Organization Administrator", delegable: true }],
      systemAdministrators: [],
      accounts: [],
    };

    const after = run(
      start,
      ["alice", { kind: "grant", grantId: "g-bob", memberId: "bob", organizationId: "mri", role: "Organization Administrator", delegable: true }],
      ["bob", { kind: "grant", grantId: "g-carol", memberId: "carol", organizationId: "mri", role: "Contributor", delegable: false }],
      ["alice", { kind: "revoke", grantId: "g-bob" }],
    );

    expect(permits(after, "carol", { kind: "contribute", organizationId: "mri" })).toEqual({ allowed: true });
  });
});

describe("Creating Organizations", () => {
  const start: Rights = {
    organizations,
    grants: [
      { id: "g-alice", memberId: "alice", organizationId: "medical", role: "Organization Administrator", delegable: false },
      { id: "g-bob", memberId: "bob", organizationId: "medical", role: "Board Manager", delegable: true },
    ],
    systemAdministrators: [],
    accounts: [],
  };
  const createRadiology = { kind: "createOrganization", organizationId: "radiology", parentId: "medical", name: "radiology" } as const;

  test("an Organization Administrator's Grant covers a sub-Organization they create", () => {
    const after = run(start, ["alice", createRadiology]);
    expect(permits(after, "alice", { kind: "view", organizationId: "radiology" })).toEqual({ allowed: true });
  });

  test("a Board Manager cannot create sub-Organizations", () => {
    expect(executeAs(start, "bob", createRadiology)).toMatchObject({ ok: false });
  });
});

describe("Moving Organizations", () => {
  const start: Rights = {
    organizations: [...organizations, { id: "diagnostics", parentId: "root", name: "diagnostics" }],
    grants: [
      { id: "g-alice", memberId: "alice", organizationId: "medical", role: "Organization Administrator", delegable: false },
      { id: "g-dee", memberId: "dee", organizationId: "diagnostics", role: "Organization Administrator", delegable: false },
    ],
    systemAdministrators: ["sam"],
    accounts: [],
  };
  const moveMriToDiagnostics = { kind: "moveOrganization", organizationId: "mri", newParentId: "diagnostics" } as const;

  test("after a move, Grants on the old parent no longer cover the Organization", () => {
    const after = run(start, ["sam", moveMriToDiagnostics]);
    expect(permits(after, "alice", { kind: "view", organizationId: "mri" })).toMatchObject({ allowed: false });
  });

  test("after a move, Grants on the new parent cover the Organization", () => {
    const after = run(start, ["sam", moveMriToDiagnostics]);
    expect(permits(after, "dee", { kind: "view", organizationId: "mri" })).toEqual({ allowed: true });
  });

  test("an Organization Administrator over only the old parent cannot move it", () => {
    expect(executeAs(start, "alice", moveMriToDiagnostics)).toMatchObject({ ok: false });
  });

  test("an Organization Administrator over both old and new parent can move it", () => {
    const withOlga: Rights = {
      ...start,
      grants: [{ id: "g-olga", memberId: "olga", organizationId: "root", role: "Organization Administrator", delegable: false }],
    };
    expect(executeAs(withOlga, "olga", moveMriToDiagnostics)).toMatchObject({ ok: true });
  });

  test("not even a System Administrator can move an Organization beneath its own descendant", () => {
    expect(executeAs(start, "sam", { kind: "moveOrganization", organizationId: "medical", newParentId: "mri" })).toMatchObject({ ok: false });
  });

  test("not even a System Administrator can move the Root Organization", () => {
    expect(executeAs(start, "sam", { kind: "moveOrganization", organizationId: "root", newParentId: "medical" })).toMatchObject({ ok: false });
  });
});

describe("Resetting Local Accounts", () => {
  // Ed is a Contributor in MRI but also administers all of Medical.
  const ed: Rights["grants"] = [
    { id: "g-ed-mri", memberId: "ed", organizationId: "mri", role: "Contributor", delegable: false },
    { id: "g-ed-medical", memberId: "ed", organizationId: "medical", role: "Organization Administrator", delegable: false },
  ];
  const rights: Rights = {
    organizations,
    grants: [
      ...ed,
      { id: "g-dana", memberId: "dana", organizationId: "mri", role: "Organization Administrator", delegable: true },
      { id: "g-olga", memberId: "olga", organizationId: "root", role: "Organization Administrator", delegable: true },
      { id: "g-oscar", memberId: "oscar", organizationId: "root", role: "Organization Administrator", delegable: false },
      { id: "g-sam", memberId: "sam", organizationId: "mri", role: "Viewer", delegable: false },
    ],
    systemAdministrators: ["sam", "sue"],
    accounts: [],
  };
  const reset = (memberId: string) => ({ kind: "resetLocalAccount", memberId }) as const;

  test("an administrator of one of a Member's Organizations cannot reset an account that holds higher Grants elsewhere", () => {
    expect(permits(rights, "dana", reset("ed"))).toMatchObject({ allowed: false });
  });

  test("a Delegable administrator covering all of a Member's Grants can reset their account", () => {
    expect(permits(rights, "olga", reset("ed"))).toEqual({ allowed: true });
  });

  test("resetting an account requires Delegable", () => {
    expect(permits(rights, "oscar", reset("ed"))).toMatchObject({ allowed: false });
  });

  test("only a System Administrator can reset an account that holds no Grants", () => {
    expect(permits(rights, "olga", reset("nobody"))).toMatchObject({ allowed: false });
  });

  test("only a System Administrator can reset a System Administrator's account", () => {
    expect(permits(rights, "olga", reset("sam"))).toMatchObject({ allowed: false });
  });

  test("a System Administrator can reset another System Administrator's account", () => {
    expect(permits(rights, "sue", reset("sam"))).toEqual({ allowed: true });
  });
});

describe("Integrity", () => {
  const rights: Rights = {
    organizations,
    grants: [{ id: "g1", memberId: "bob", organizationId: "mri", role: "Viewer", delegable: false }],
    systemAdministrators: ["sam"],
    accounts: [],
  };

  test("a Grant cannot be made on an Organization that does not exist", () => {
    expect(
      executeAs(rights, "sam", { kind: "grant", grantId: "g2", memberId: "bob", organizationId: "nowhere", role: "Viewer", delegable: false }),
    ).toMatchObject({ ok: false });
  });

  test("a Grant cannot reuse an existing Grant's identity", () => {
    expect(
      executeAs(rights, "sam", { kind: "grant", grantId: "g1", memberId: "carol", organizationId: "ct", role: "Viewer", delegable: false }),
    ).toMatchObject({ ok: false });
  });

  test("an Organization cannot reuse an existing Organization's identity", () => {
    expect(executeAs(rights, "sam", { kind: "createOrganization", organizationId: "ct", parentId: "finance", name: "ct" })).toMatchObject({ ok: false });
  });

  test("an Organization cannot be created under a parent that does not exist", () => {
    expect(executeAs(rights, "sam", { kind: "createOrganization", organizationId: "new", parentId: "nowhere", name: "new" })).toMatchObject({ ok: false });
  });

  test("an Organization cannot be moved under a parent that does not exist", () => {
    expect(executeAs(rights, "sam", { kind: "moveOrganization", organizationId: "mri", newParentId: "nowhere" })).toMatchObject({ ok: false });
  });
});

describe("History of rights changes", () => {
  const start: Rights = {
    organizations,
    grants: [{ id: "g-bob", memberId: "bob", organizationId: "mri", role: "Contributor", delegable: false }],
    systemAdministrators: ["sam"],
    accounts: [],
  };

  test("making a Grant is recorded", () => {
    expect(
      executeAs(start, "sam", { kind: "grant", grantId: "g-carol", memberId: "carol", organizationId: "ct", role: "Viewer", delegable: true }),
    ).toMatchObject({
      ok: true,
      history: [{ at, actor: "sam", kind: "grantMade", grantId: "g-carol", memberId: "carol", organizationId: "ct", role: "Viewer", delegable: true }],
    });
  });

  test("revoking a Grant is recorded with what it was", () => {
    expect(executeAs(start, "sam", { kind: "revoke", grantId: "g-bob" })).toMatchObject({
      ok: true,
      history: [{ at, actor: "sam", kind: "grantRevoked", grantId: "g-bob", memberId: "bob", organizationId: "mri", role: "Contributor" }],
    });
  });

  test("creating an Organization is recorded", () => {
    expect(executeAs(start, "sam", { kind: "createOrganization", organizationId: "radiology", parentId: "medical", name: "radiology" })).toMatchObject({
      ok: true,
      history: [{ at, actor: "sam", kind: "organizationCreated", organizationId: "radiology", parentId: "medical" }],
    });
  });

  test("moving an Organization is recorded with its old and new parent", () => {
    expect(executeAs(start, "sam", { kind: "moveOrganization", organizationId: "mri", newParentId: "finance" })).toMatchObject({
      ok: true,
      history: [{ at, actor: "sam", kind: "organizationMoved", organizationId: "mri", from: "medical", to: "finance" }],
    });
  });
});

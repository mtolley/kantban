import { describe, expect, test } from "vitest";
import { SYSTEM, execute, permits, type Snapshot } from "./index.ts";

// Root (Level Scheme: Story) — one MRI Board. Lee is leaving; Sam is a System Administrator.
const at = new Date("2026-12-01T09:00:00Z");
const item = (id: string, columnId: string, owners: string[]) => ({
  id,
  boardId: "mri",
  columnId,
  parentId: null,
  archived: false,
  rank: id,
  title: id,
  description: "",
  owners,
});
const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "mri", parentId: "root", name: "mri" },
      { id: "ct", parentId: "root", name: "ct" },
    ],
    grants: [
      { id: "g-lee-mri", memberId: "lee", organizationId: "mri", role: "Contributor", delegable: false },
      { id: "g-lee-ct", memberId: "lee", organizationId: "ct", role: "Viewer", delegable: false },
      { id: "g-carl", memberId: "carl", organizationId: "mri", role: "Contributor", delegable: false },
    ],
    systemAdministrators: ["sam"],
    accounts: [],
  },
  flow: { dependencies: [],
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "story", name: "story" }] }],
    boards: [
      {
        id: "mri",
        name: "MRI",
        organizationId: "mri",
        levelId: "story",
        columns: [
          { id: "doing", name: "Doing", state: "In Progress" },
          { id: "todo", name: "To do", state: "Not Started" },
          { id: "done", name: "Done", state: "Done" },
        ],
      },
    ],
    workItems: [item("a", "doing", ["lee", "carl"]), item("b", "done", ["lee"])],
  },
};
const offboardLee = { kind: "offboardMember", memberId: "lee", trigger: "Disabled in the identity provider" } as const;

describe("Leavers", () => {
  test("offboarding revokes all of a Member's Grants", () => {
    const result = execute(start, SYSTEM, offboardLee, at);
    if (!result.ok) throw new Error(result.reason);
    expect(permits(result.snapshot.rights, "lee", { kind: "view", organizationId: "ct" })).toMatchObject({ allowed: false });
  });

  test("offboarding removes the Member as Owner of unfinished Work Items only", () => {
    const result = execute(start, SYSTEM, offboardLee, at);
    if (!result.ok) throw new Error(result.reason);
    expect(result.snapshot.flow.workItems.map((w) => [w.id, w.owners])).toEqual([
      ["a", ["carl"]],
      ["b", ["lee"]],
    ]);
  });

  test("offboarding is recorded with its trigger, and each revocation and removal with it", () => {
    expect(execute(start, SYSTEM, offboardLee, at)).toMatchObject({
      ok: true,
      history: [
        { actor: "system", kind: "memberOffboarded", memberId: "lee", trigger: "Disabled in the identity provider" },
        { actor: "system", kind: "grantRevoked", grantId: "g-lee-mri" },
        { actor: "system", kind: "grantRevoked", grantId: "g-lee-ct" },
        { actor: "system", kind: "ownerRemoved", workItemId: "a", memberId: "lee" },
      ],
    });
  });

  test("a System Administrator can offboard a Member by hand", () => {
    const result = execute(start, "sam", offboardLee, at);
    expect(result.ok && result.history[0]).toMatchObject({ actor: "sam", kind: "memberOffboarded" });
  });

  test("no one else can offboard a Member, however senior", () => {
    const withAdmin: Snapshot = {
      ...start,
      rights: {
        ...start.rights,
        grants: [...start.rights.grants, { id: "g-olga", memberId: "olga", organizationId: "root", role: "Organization Administrator", delegable: true }],
      },
    };
    expect(execute(withAdmin, "olga", offboardLee, at)).toMatchObject({ ok: false });
  });

  test("the system actor cannot be given Grants", () => {
    expect(
      execute(start, "sam", { kind: "grant", grantId: "g-x", memberId: SYSTEM, organizationId: "mri", role: "Viewer", delegable: false }, at),
    ).toMatchObject({ ok: false });
  });
});

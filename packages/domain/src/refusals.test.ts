import { describe, expect, test } from "vitest";
import { execute, type Command, type Snapshot } from "./index.ts";

// One Story Board in MRI. Carl contributes; Vic only views.
const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "mri", parentId: "root", name: "mri" },
    ],
    grants: [
      { id: "g-carl", memberId: "carl", organizationId: "mri", role: "Contributor", delegable: false },
      { id: "g-vic", memberId: "vic", organizationId: "mri", role: "Viewer", delegable: false },
    ],
    systemAdministrators: [],
    accounts: [],
  },
  flow: {
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
    boards: [
      {
        id: "mri",
        name: "MRI",
        organizationId: "mri",
        levelId: "story",
        columns: [
          { id: "todo", name: "To do", state: "Not Started" },
          { id: "doing", name: "Doing", state: "In Progress" },
          { id: "done", name: "Done", state: "Done" },
        ],
      },
    ],
    workItems: [{ id: "s1", boardId: "mri", columnId: "todo", parentId: null, archived: false, rank: "V", title: "s1", description: "", owners: [] }],
    dependencies: [],
  },
};
const at = new Date("2026-12-01T09:00:00Z");
const refusalOf = (actor: string, command: Command) => {
  const result = execute(start, actor, command, at);
  return result.ok ? "accepted" : result.refusal;
};

describe("Refusals say what kind of refusal they are", () => {
  test("lacking the right to do something is forbidden", () => {
    expect(refusalOf("vic", { kind: "moveWorkItem", workItemId: "s1", columnId: "doing" })).toBe("forbidden");
  });

  test("referring to something that does not exist is not found", () => {
    expect(refusalOf("carl", { kind: "moveWorkItem", workItemId: "nope", columnId: "doing" })).toBe("notFound");
  });

  test("creating something whose identity or name is taken is a conflict", () => {
    expect(refusalOf("carl", { kind: "addWorkItem", workItemId: "s1", columnId: "todo", parentId: null, title: "again" })).toBe("conflict");
  });

  test("breaking a rule of the domain is invalid", () => {
    expect(refusalOf("carl", { kind: "addWorkItem", workItemId: "s2", columnId: "todo", parentId: "s1", title: "child" })).toBe("invalid");
  });

  test("every refusal anywhere carries a kind", () => {
    const kinds = new Set(["forbidden", "notFound", "conflict", "invalid"]);
    const refusals = (["carl", "vic", "nobody"] as const).flatMap((actor) =>
      [
        { kind: "archiveWorkItem", workItemId: "nope" },
        { kind: "editWorkItem", workItemId: "s1", title: " " },
        { kind: "grant", grantId: "g-carl", memberId: "x", organizationId: "mri", role: "Viewer", delegable: false },
        { kind: "removeDependency", dependencyId: "nope" },
        { kind: "renameColumn", columnId: "nope", name: "x" },
        { kind: "disableLocalAccount", memberId: "nope" },
      ].map((c) => execute(start, actor, c as Command, at)),
    );
    expect(refusals.filter((r) => !r.ok && !kinds.has(r.refusal))).toEqual([]);
  });
});

import { describe, expect, test } from "vitest";
import { execute, type Command, type HistoryEntry, type Snapshot } from "./index.ts";

// Root (Level Scheme: Story) — one MRI Board.
// Carl contributes; Vic only views; Nobody holds no Grant.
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
  flow: { dependencies: [],
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "story", name: "story" }] }],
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
    workItems: [],
  },
};

const at = new Date("2026-12-01T09:00:00Z");

function play(from: Snapshot, ...steps: [actor: string, command: Command][]): { snapshot: Snapshot; history: HistoryEntry[] } {
  return steps.reduce(
    ({ snapshot, history }, [actor, command]) => {
      const result = execute(snapshot, actor, command, at);
      if (!result.ok) throw new Error(`${actor} was refused ${command.kind}: ${result.reason}`);
      return { snapshot: result.snapshot, history: [...history, ...result.history] };
    },
    { snapshot: from, history: [] as HistoryEntry[] },
  );
}

const workItem = (snapshot: Snapshot, id: string) => snapshot.flow.workItems.find((w) => w.id === id);

const withStory = play(start, [
  "carl",
  { kind: "addWorkItem", workItemId: "s1", columnId: "todo", parentId: null, title: "Book MRI slots online", description: "Patients pick their own slot." },
]).snapshot;

describe("Work Item content", () => {
  test("a Work Item is added with its title and description", () => {
    expect(workItem(withStory, "s1")).toMatchObject({ title: "Book MRI slots online", description: "Patients pick their own slot." });
  });

  test("a description is optional", () => {
    const { snapshot } = play(start, ["carl", { kind: "addWorkItem", workItemId: "s2", columnId: "todo", parentId: null, title: "Triage" }]);
    expect(workItem(snapshot, "s2")?.description).toBe("");
  });

  test("a title is required", () => {
    expect(
      execute(start, "carl", { kind: "addWorkItem", workItemId: "s2", columnId: "todo", parentId: null, title: "   " }, at),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/title/) });
  });

  test("a Contributor can edit the title and description", () => {
    const { snapshot } = play(withStory, ["carl", { kind: "editWorkItem", workItemId: "s1", title: "Self-service MRI booking", description: "" }]);
    expect(workItem(snapshot, "s1")).toMatchObject({ title: "Self-service MRI booking", description: "" });
  });

  test("editing records what changed in History", () => {
    expect(execute(withStory, "carl", { kind: "editWorkItem", workItemId: "s1", title: "Self-service MRI booking" }, at)).toMatchObject({
      ok: true,
      history: [{ kind: "workItemEdited", workItemId: "s1", title: { from: "Book MRI slots online", to: "Self-service MRI booking" } }],
    });
  });

  test("a Viewer cannot edit", () => {
    expect(execute(withStory, "vic", { kind: "editWorkItem", workItemId: "s1", title: "Nope" }, at)).toMatchObject({ ok: false });
  });
});

describe("Owners", () => {
  const owners = (snapshot: Snapshot) => workItem(snapshot, "s1")?.owners;

  test("a Contributor can make a Member an Owner", () => {
    expect(owners(play(withStory, ["carl", { kind: "addOwner", workItemId: "s1", memberId: "vic" }]).snapshot)).toEqual(["vic"]);
  });

  test("an Owner can be removed", () => {
    const { snapshot } = play(
      withStory,
      ["carl", { kind: "addOwner", workItemId: "s1", memberId: "vic" }],
      ["carl", { kind: "removeOwner", workItemId: "s1", memberId: "vic" }],
    );
    expect(owners(snapshot)).toEqual([]);
  });

  test("only a Member can be an Owner", () => {
    expect(execute(withStory, "carl", { kind: "addOwner", workItemId: "s1", memberId: "nobody" }, at)).toMatchObject({ ok: false });
  });

  test("being an Owner grants no rights", () => {
    const { snapshot } = play(withStory, ["carl", { kind: "addOwner", workItemId: "s1", memberId: "vic" }]);
    expect(execute(snapshot, "vic", { kind: "moveWorkItem", workItemId: "s1", columnId: "doing" }, at)).toMatchObject({ ok: false });
  });

  test("Owner changes are recorded in History", () => {
    const { history } = play(
      withStory,
      ["carl", { kind: "addOwner", workItemId: "s1", memberId: "vic" }],
      ["carl", { kind: "removeOwner", workItemId: "s1", memberId: "vic" }],
    );
    expect(history).toMatchObject([
      { kind: "ownerAdded", workItemId: "s1", memberId: "vic" },
      { kind: "ownerRemoved", workItemId: "s1", memberId: "vic" },
    ]);
  });
});

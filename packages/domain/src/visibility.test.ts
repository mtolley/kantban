import { describe, expect, test } from "vitest";
import { visibilityOf, type Snapshot } from "./index.ts";

// Root (Level Scheme: Portfolio → Initiative → Story)
// ├── Portfolio — "Imaging strategy"
// ├── Imaging   — "AI triage" and "Reporting", both under Imaging strategy
// ├── MRI       — MRI Story under AI triage
// └── CT        — CT Story under AI triage
//
// Paula views the Portfolio Organization; Mo contributes in MRI. Neither holds any other Grant.
const columns = [
  { id: "todo", name: "todo", state: "Not Started" },
  { id: "doing", name: "doing", state: "In Progress" },
  { id: "done", name: "done", state: "Done" },
] as const;
const board = (id: string, organizationId: string, levelId: string) => ({
  id,
  name: id,
  organizationId,
  levelId,
  columns: columns.map((c) => ({ id: `${id}-${c.id}`, name: c.id, state: c.state })),
});
const item = (id: string, boardId: string, parentId: string | null) => ({
  id,
  boardId,
  columnId: `${boardId}-todo`,
  parentId,
  archived: false,
  rank: "V",
  title: id,
  description: "",
  owners: [],
});

const snapshot: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "root" },
      { id: "portfolio", parentId: "root", name: "portfolio" },
      { id: "imaging", parentId: "root", name: "imaging" },
      { id: "mri", parentId: "root", name: "mri" },
      { id: "ct", parentId: "root", name: "ct" },
    ],
    grants: [
      { id: "g-paula", memberId: "paula", organizationId: "portfolio", role: "Viewer", delegable: false },
      { id: "g-mo", memberId: "mo", organizationId: "mri", role: "Contributor", delegable: false },
    ],
    systemAdministrators: [],
    accounts: [],
  },
  flow: { dependencies: [],
    levelSchemes: [{ id: "scheme", organizationId: "root", levels: [{ id: "portfolio", name: "portfolio" }, { id: "initiative", name: "initiative" }, { id: "story", name: "story" }] }],
    boards: [
      board("portfolio-board", "portfolio", "portfolio"),
      board("programme", "imaging", "initiative"),
      board("mri-board", "mri", "story"),
      board("ct-board", "ct", "story"),
    ],
    workItems: [
      item("strategy", "portfolio-board", null),
      item("triage", "programme", "strategy"),
      item("reporting", "programme", "strategy"),
      item("mri-1", "mri-board", "triage"),
      item("ct-1", "ct-board", "triage"),
    ],
  },
};

describe("Visibility", () => {
  test("a Grant gives full visibility of Work Items on that Organization's Boards", () => {
    expect(visibilityOf(snapshot, "mo", "mri-1")).toBe("full");
  });

  test("a portfolio manager has summary visibility of descendants at any depth, in Organizations they hold no Grant on", () => {
    expect(visibilityOf(snapshot, "paula", "ct-1")).toBe("summary");
  });

  test("a team has summary visibility of every ancestor of its own Work Items", () => {
    expect(visibilityOf(snapshot, "mo", "strategy")).toBe("summary");
  });

  test("seeing a Work Item gives no visibility of its siblings in other Organizations", () => {
    expect(visibilityOf(snapshot, "mo", "ct-1")).toBe("none");
  });

  test("seeing an ancestor's summary gives no visibility of that ancestor's other children", () => {
    expect(visibilityOf(snapshot, "mo", "reporting")).toBe("none");
  });

  test("a Member with no Grants sees nothing", () => {
    expect(visibilityOf(snapshot, "nobody", "strategy")).toBe("none");
  });

  test("Archived Work Items follow the same rules", () => {
    const archived: Snapshot = {
      ...snapshot,
      flow: { ...snapshot.flow, workItems: snapshot.flow.workItems.map((w) => (w.id === "mri-1" ? { ...w, archived: true } : w)) },
    };
    expect(visibilityOf(archived, "paula", "mri-1")).toBe("summary");
  });
});

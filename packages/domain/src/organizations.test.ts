import { describe, expect, test } from "vitest";
import { execute, install, type Command, type Snapshot } from "./index.ts";

const at = new Date("2026-12-01T09:00:00Z");
// Root ── Medical ── MRI; Imaging beside Medical. Olga administers Medical; Dana administers MRI.
const start: Snapshot = {
  rights: {
    organizations: [
      { id: "root", parentId: null, name: "Enterprise" },
      { id: "medical", parentId: "root", name: "Medical" },
      { id: "mri", parentId: "medical", name: "MRI" },
      { id: "imaging", parentId: "root", name: "Imaging" },
    ],
    grants: [
      { id: "g-olga", memberId: "olga", organizationId: "medical", role: "Organization Administrator", delegable: false },
      { id: "g-dana", memberId: "dana", organizationId: "mri", role: "Organization Administrator", delegable: false },
    ],
    systemAdministrators: [],
    accounts: [],
  },
  flow: { levelSchemes: [], boards: [], workItems: [], dependencies: [] },
};
const run = (from: Snapshot, actor: string, command: Command) => execute(from, actor, command, at);

describe("Organization names", () => {
  test("a new install names its Root Organization", () => {
    const installed = install({ rootOrganizationId: "root", rootName: "St Elsewhere Health", administrator: { memberId: "m", username: "admin" } }, at);
    expect(installed.snapshot.rights.organizations).toEqual([{ id: "root", parentId: null, name: "St Elsewhere Health" }]);
  });

  test("a sub-Organization is created with its name", () => {
    const result = run(start, "olga", { kind: "createOrganization", organizationId: "ct", parentId: "medical", name: "CT" });
    expect(result.ok && result.snapshot.rights.organizations.find((o) => o.id === "ct")).toEqual({ id: "ct", parentId: "medical", name: "CT" });
  });

  test("an Organization needs a name", () => {
    expect(run(start, "olga", { kind: "createOrganization", organizationId: "ct", parentId: "medical", name: "  " })).toMatchObject({
      ok: false,
      refusal: "invalid",
    });
  });

  test("an Organization Administrator over an Organization can rename it, and the rename is recorded", () => {
    expect(run(start, "olga", { kind: "renameOrganization", organizationId: "mri", name: "Magnetic Resonance" })).toMatchObject({
      ok: true,
      history: [{ kind: "organizationRenamed", organizationId: "mri", from: "MRI", to: "Magnetic Resonance" }],
    });
  });

  test("nobody can rename an Organization they do not administer", () => {
    expect(run(start, "dana", { kind: "renameOrganization", organizationId: "medical", name: "Clinical" })).toMatchObject({ ok: false, refusal: "forbidden" });
  });
});

describe("Level Schemes", () => {
  const define = (organizationId: string, ...names: string[]): Command => ({
    kind: "defineLevelScheme",
    levelSchemeId: `scheme-${organizationId}`,
    organizationId,
    levels: names.map((name) => ({ id: `${organizationId}-${name.toLowerCase()}`, name })),
  });
  const defined = (() => {
    const r = run(start, "olga", define("medical", "Initiative", "Story"));
    if (!r.ok) throw new Error(r.reason);
    return r.snapshot;
  })();

  test("an Organization Administrator defines a Level Scheme, and Boards below can then use its Levels", () => {
    const board: Command = {
      kind: "createBoard",
      boardId: "b",
      name: "MRI Stories",
      organizationId: "mri",
      levelId: "medical-story",
      columns: [
        { id: "c1", name: "To do", state: "Not Started" },
        { id: "c2", name: "Doing", state: "In Progress" },
        { id: "c3", name: "Done", state: "Done" },
      ],
    };
    expect(run(defined, "dana", board)).toMatchObject({ ok: true });
  });

  test("defining is recorded with its Levels", () => {
    expect(run(start, "olga", define("medical", "Initiative", "Story"))).toMatchObject({
      ok: true,
      history: [{ kind: "levelSchemeDefined", levelSchemeId: "scheme-medical", organizationId: "medical", levels: [{ name: "Initiative" }, { name: "Story" }] }],
    });
  });

  test("an Organization below one that defines a Level Scheme cannot define its own", () => {
    expect(run(defined, "dana", define("mri", "Epic"))).toMatchObject({ ok: false, refusal: "invalid" });
  });

  test("an Organization above one that defines a Level Scheme cannot define one either", () => {
    const withAdmin: Snapshot = {
      ...defined,
      rights: { ...defined.rights, systemAdministrators: ["sam"] },
    };
    expect(run(withAdmin, "sam", define("root", "Portfolio"))).toMatchObject({ ok: false, refusal: "invalid" });
  });

  test("separate branches can each define their own Level Scheme", () => {
    const withAdmin: Snapshot = { ...defined, rights: { ...defined.rights, systemAdministrators: ["sam"] } };
    expect(run(withAdmin, "sam", define("imaging", "Programme", "Task"))).toMatchObject({ ok: true });
  });

  test("defining a Level Scheme needs Organization Administrator", () => {
    const boardManager: Snapshot = {
      ...start,
      rights: { ...start.rights, grants: [{ id: "g-bo", memberId: "bo", organizationId: "imaging", role: "Board Manager", delegable: true }] },
    };
    expect(run(boardManager, "bo", define("imaging", "Programme"))).toMatchObject({ ok: false, refusal: "forbidden" });
  });

  test("a Level Scheme needs at least one Level, each with a name", () => {
    expect([run(start, "olga", define("medical")), run(start, "olga", define("medical", " "))]).toMatchObject([
      { ok: false, refusal: "invalid" },
      { ok: false, refusal: "invalid" },
    ]);
  });

  test("a Level can be renamed at any time", () => {
    const result = run(defined, "olga", { kind: "renameLevel", levelId: "medical-initiative", name: "Programme" });
    expect(result.ok && result.snapshot.flow.levelSchemes[0]!.levels.map((l) => l.name)).toEqual(["Programme", "Story"]);
  });

  test("Levels can be added at the top and at the bottom", () => {
    const top = run(defined, "olga", { kind: "addLevel", levelSchemeId: "scheme-medical", level: { id: "medical-portfolio", name: "Portfolio" }, position: "top" });
    if (!top.ok) throw new Error(top.reason);
    const bottom = run(top.snapshot, "olga", { kind: "addLevel", levelSchemeId: "scheme-medical", level: { id: "medical-task", name: "Task" }, position: "bottom" });
    expect(bottom.ok && bottom.snapshot.flow.levelSchemes[0]!.levels.map((l) => l.name)).toEqual(["Portfolio", "Initiative", "Story", "Task"]);
  });

  test("Level changes are recorded and need Organization Administrator over the defining Organization", () => {
    expect([
      run(defined, "olga", { kind: "renameLevel", levelId: "medical-story", name: "Feature" }),
      run(defined, "dana", { kind: "renameLevel", levelId: "medical-story", name: "Feature" }),
    ]).toMatchObject([
      { ok: true, history: [{ kind: "levelRenamed", levelSchemeId: "scheme-medical", levelId: "medical-story", from: "Story", to: "Feature" }] },
      { ok: false, refusal: "forbidden" },
    ]);
  });
});

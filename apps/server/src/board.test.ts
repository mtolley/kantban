import type { Command } from "@kantban/domain";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import { runCommand } from "./commands/run-command.ts";
import type { Db } from "./db/connect.ts";
import { readSnapshot } from "./db/store.ts";
import { prepare } from "./start.ts";
import { freshDatabase } from "./test/database.ts";

const HOUR = 60 * 60 * 1000;
const opened: { app: FastifyInstance; db: Db }[] = [];
afterEach(async () => {
  for (const { app, db } of opened.splice(0)) {
    await app.close();
    await db.destroy();
  }
});

/**
 * An install with Root → Imaging (Programme Board of Initiatives) and Root → MRI (Story Board),
 * Initiative "triage" in Imaging, and a Contributor (carl) and a Viewer (vic) in MRI.
 */
async function enterprise() {
  const db = await freshDatabase();
  const clock = { now: new Date("2026-12-01T09:00:00Z") };
  await prepare(db, { adminUsername: "admin", adminPassword: "admin pw" }, () => clock.now);
  const app = buildApp({ db, now: () => clock.now });
  opened.push({ app, db });
  const { rights } = await readSnapshot(db);
  const root = rights.organizations[0]!.id;
  const adminId = rights.systemAdministrators[0]!;
  const columns = (prefix: string) => [
    { id: `${prefix}-todo`, name: "To do", state: "Not Started" as const },
    { id: `${prefix}-doing`, name: "Doing", state: "In Progress" as const },
    { id: `${prefix}-done`, name: "Done", state: "Done" as const },
  ];
  const setup: Command[] = [
    { kind: "defineLevelScheme", levelSchemeId: "scheme", organizationId: root, levels: [{ id: "initiative", name: "Initiative" }, { id: "story", name: "Story" }] },
    { kind: "createOrganization", organizationId: "imaging", parentId: root, name: "Imaging" },
    { kind: "createOrganization", organizationId: "mri", parentId: root, name: "MRI" },
    { kind: "createBoard", boardId: "programme", name: "Programme", organizationId: "imaging", levelId: "initiative", columns: columns("p") },
    { kind: "createBoard", boardId: "mri-board", name: "MRI", organizationId: "mri", levelId: "story", columns: columns("m") },
    { kind: "addWorkItem", workItemId: "triage", columnId: "p-todo", parentId: null, title: "AI triage" },
  ];
  for (const c of setup) {
    const r = await runCommand(db, adminId, c, { at: clock.now });
    if (!r.ok) throw new Error(`${c.kind}: ${r.reason}`);
  }
  const account = async (username: string, organizationId: string, role: string) => {
    const admin = await signIn(app, "admin", "admin pw");
    await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/local-accounts`,
      headers: as(admin),
      payload: { username, password: `${username} pw`, role, delegable: false },
    });
    return signIn(app, username, `${username} pw`);
  };
  return {
    db,
    app,
    clock,
    carl: await account("carl", "mri", "Contributor"),
    vic: await account("vic", "mri", "Viewer"),
    // Carl can see the Programme Board too, so he may link Stories to its Initiatives.
    carlSeesImaging: async () => {
      const r = await runCommand(db, adminId, { kind: "grant", grantId: "g-carl-imaging", memberId: await memberIdOf(app, "carl"), organizationId: "imaging", role: "Viewer", delegable: false }, { at: clock.now });
      if (!r.ok) throw new Error(r.reason);
    },
  };
}

type App = FastifyInstance;
const signIn = async (app: App, username: string, password: string) =>
  (await app.inject({ method: "POST", url: "/v1/session", payload: { username, password } })).json().token as string;
const memberIdOf = async (app: App, username: string) =>
  (await app.inject({ method: "GET", url: "/v1/session", headers: as(await signIn(app, username, `${username} pw`)) })).json().memberId as string;
const as = (token: string) => ({ authorization: `Bearer ${token}` });
const board = (app: App, token: string, id = "mri-board") => app.inject({ method: "GET", url: `/v1/boards/${id}`, headers: as(token) });
const add = (app: App, token: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: "/v1/boards/mri-board/work-items", headers: { ...as(token), ...headers }, payload });
const cardsIn = (view: { columns: { id: string; workItems: { title: string }[] }[] }, columnId: string) =>
  view.columns.find((c) => c.id === columnId)!.workItems.map((w) => w.title);

describe("Reading a Board", () => {
  test("a Member who can see the Board gets its Columns in order, each with its queue", async () => {
    const { app, carl, vic } = await enterprise();
    await add(app, carl, { columnId: "m-todo", title: "First" });
    await add(app, carl, { columnId: "m-todo", title: "Second" });
    const view = (await board(app, vic)).json();
    expect([view.name, view.columns.map((c: { name: string; state: string }) => `${c.name}:${c.state}`), cardsIn(view, "m-todo")]).toEqual([
      "MRI",
      ["To do:Not Started", "Doing:In Progress", "Done:Done"],
      ["First", "Second"],
    ]);
  });

  test("each card shows its State, Owners, age and a summary of its parent", async () => {
    const { app, clock, carl, carlSeesImaging } = await enterprise();
    await carlSeesImaging();
    const id = (await add(app, carl, { columnId: "m-todo", title: "Book slots", parentId: "triage" })).json().id as string;
    await app.inject({ method: "POST", url: `/v1/work-items/${id}/move`, headers: as(carl), payload: { columnId: "m-doing" } });
    clock.now = new Date(clock.now.getTime() + 5 * HOUR);
    const card = (await board(app, carl)).json().columns[1].workItems[0];
    expect(card).toEqual({
      id,
      title: "Book slots",
      description: "",
      state: "In Progress",
      owners: [],
      ageMs: 5 * HOUR,
      parent: { id: "triage", title: "AI triage", state: "In Progress" },
    });
  });

  test("a Board the Member cannot see does not exist for them", async () => {
    const { app, carl } = await enterprise();
    expect([(await board(app, carl, "programme")).statusCode, (await board(app, carl, "nowhere")).statusCode]).toEqual([404, 404]);
  });

  test("reading a Board needs a Session", async () => {
    const { app } = await enterprise();
    expect((await app.inject({ method: "GET", url: "/v1/boards/mri-board" })).statusCode).toBe(401);
  });
});

describe("Working on a Board", () => {
  test("a Contributor adds a Work Item, which joins the bottom of its Column", async () => {
    const { app, carl } = await enterprise();
    await add(app, carl, { columnId: "m-todo", title: "First" });
    const added = await add(app, carl, { columnId: "m-todo", title: "Second", description: "Details" });
    expect([added.statusCode, cardsIn((await board(app, carl)).json(), "m-todo")]).toEqual([201, ["First", "Second"]]);
  });

  test("a Work Item can only be added to one of this Board's Columns", async () => {
    const { app, carl } = await enterprise();
    expect((await add(app, carl, { columnId: "p-todo", title: "Wrong board" })).statusCode).toBe(422);
  });

  test("moving a Work Item changes its State and its parent's derived State", async () => {
    const { app, carl, carlSeesImaging } = await enterprise();
    await carlSeesImaging();
    const id = (await add(app, carl, { columnId: "m-todo", title: "Book slots", parentId: "triage" })).json().id as string;
    const moved = await app.inject({ method: "POST", url: `/v1/work-items/${id}/move`, headers: as(carl), payload: { columnId: "m-done" } });
    const programme = (await board(app, carl, "programme")).json();
    expect([moved.statusCode, cardsIn(programme, "p-done")]).toEqual([204, ["AI triage"]]);
  });

  test("a Work Item can be dropped at a chosen spot, and reordered within its Column", async () => {
    const { app, carl } = await enterprise();
    const ids: string[] = [];
    for (const title of ["A", "B", "C"]) ids.push((await add(app, carl, { columnId: "m-todo", title })).json().id);
    const d = (await add(app, carl, { columnId: "m-doing", title: "D" })).json().id as string;
    await app.inject({ method: "POST", url: `/v1/work-items/${d}/move`, headers: as(carl), payload: { columnId: "m-todo", beforeWorkItemId: ids[1] } });
    await app.inject({ method: "POST", url: `/v1/work-items/${ids[2]}/reorder`, headers: as(carl), payload: { beforeWorkItemId: ids[0] } });
    expect(cardsIn((await board(app, carl)).json(), "m-todo")).toEqual(["C", "A", "D", "B"]);
  });

  test("a Work Item's title and description can be edited", async () => {
    const { app, carl } = await enterprise();
    const id = (await add(app, carl, { columnId: "m-todo", title: "Typo" })).json().id as string;
    const edited = await app.inject({ method: "PATCH", url: `/v1/work-items/${id}`, headers: as(carl), payload: { title: "Fixed" } });
    expect([edited.statusCode, cardsIn((await board(app, carl)).json(), "m-todo")]).toEqual([204, ["Fixed"]]);
  });

  test("the domain's refusals come back with the right status", async () => {
    const { app, carl, vic } = await enterprise();
    const id = (await add(app, carl, { columnId: "m-todo", title: "Mine" })).json().id as string;
    expect([
      (await app.inject({ method: "POST", url: `/v1/work-items/${id}/move`, headers: as(vic), payload: { columnId: "m-doing" } })).statusCode,
      (await app.inject({ method: "POST", url: "/v1/work-items/nope/move", headers: as(carl), payload: { columnId: "m-doing" } })).statusCode,
      (await add(app, carl, { columnId: "m-todo", title: " " })).statusCode,
    ]).toEqual([403, 404, 422]);
  });

  test("retrying an addition with the same Idempotency-Key adds it once", async () => {
    const { app, carl } = await enterprise();
    const first = await add(app, carl, { columnId: "m-todo", title: "Once" }, { "idempotency-key": "k-1" });
    const retry = await add(app, carl, { columnId: "m-todo", title: "Once" }, { "idempotency-key": "k-1" });
    expect([first.json().id === retry.json().id, retry.statusCode, cardsIn((await board(app, carl)).json(), "m-todo")]).toEqual([true, 201, ["Once"]]);
  });
});

describe("The API describes itself", () => {
  test("an OpenAPI document lists every endpoint", async () => {
    const { app } = await enterprise();
    const spec = (await app.inject({ method: "GET", url: "/v1/openapi.json" })).json();
    expect([spec.openapi.startsWith("3."), Object.keys(spec.paths).sort()]).toEqual([
      true,
      [
        "/health",
        "/v1/boards/{boardId}",
        "/v1/boards/{boardId}/column-order",
        "/v1/boards/{boardId}/columns",
        "/v1/boards/{boardId}/events",
        "/v1/boards/{boardId}/wip-limit",
        "/v1/boards/{boardId}/work-items",
        "/v1/columns/{columnId}",
        "/v1/columns/{columnId}/remap",
        "/v1/columns/{columnId}/wip-limit",
        "/v1/grants/{grantId}",
        "/v1/levels/{levelId}",
        "/v1/members/{memberId}/disable",
        "/v1/members/{memberId}/password-reset",
        "/v1/organizations",
        "/v1/organizations/{organizationId}",
        "/v1/organizations/{organizationId}/boards",
        "/v1/organizations/{organizationId}/grants",
        "/v1/organizations/{organizationId}/level-scheme",
        "/v1/organizations/{organizationId}/levels",
        "/v1/organizations/{organizationId}/local-accounts",
        "/v1/organizations/{organizationId}/move",
        "/v1/organizations/{organizationId}/organizations",
        "/v1/session",
        "/v1/session/password",
        "/v1/work-items/{workItemId}",
        "/v1/work-items/{workItemId}/move",
        "/v1/work-items/{workItemId}/reorder",
      ],
    ]);
  });
});

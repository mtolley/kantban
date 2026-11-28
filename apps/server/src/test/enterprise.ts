import type { Command } from "@kantban/domain";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../app.ts";
import { runCommand } from "../commands/run-command.ts";
import type { Db } from "../db/connect.ts";
import { readSnapshot } from "../db/store.ts";
import { prepare } from "../start.ts";
import { freshDatabase } from "./database.ts";

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

type App = FastifyInstance;
export const as = (token: string) => ({ authorization: `Bearer ${token}` });
export const signIn = async (app: App, username: string, password = `${username} pw`) =>
  (await app.inject({ method: "POST", url: "/v1/session", payload: { username, password } })).json().token as string;

const opened: { app: App; db: Db }[] = [];
/** Closes every enterprise the test opened; call from `afterEach`. */
export async function closeEnterprises(): Promise<void> {
  for (const { app, db } of opened.splice(0)) {
    await app.close();
    await db.destroy();
  }
}

/**
 * An install whose Root defines Initiative over Story, with four Organizations beneath it:
 *
 * - Imaging: the Programme Board (Initiatives), holding "triage"
 * - MRI and CT: a Story Board each (columns m-… and c-…)
 * - Finance: a Story Board nobody below can see
 *
 * Carl contributes to MRI and CT and views Imaging. Vic views MRI. Pat views Imaging only, as a portfolio
 * manager would. The administrator is "admin".
 */
export async function enterprise() {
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
  /** Runs a command as the administrator, at the clock's time. */
  const run = async (c: Command) => {
    const r = await runCommand(db, adminId, c, { at: clock.now });
    if (!r.ok) throw new Error(`${c.kind}: ${r.reason}`);
  };
  for (const c of [
    { kind: "defineLevelScheme", levelSchemeId: "scheme", organizationId: root, levels: [{ id: "initiative", name: "Initiative" }, { id: "story", name: "Story" }] },
    { kind: "createOrganization", organizationId: "imaging", parentId: root, name: "Imaging" },
    { kind: "createOrganization", organizationId: "mri", parentId: root, name: "MRI" },
    { kind: "createOrganization", organizationId: "ct", parentId: root, name: "CT" },
    { kind: "createOrganization", organizationId: "finance", parentId: root, name: "Finance" },
    { kind: "createBoard", boardId: "programme", name: "Programme", organizationId: "imaging", levelId: "initiative", columns: columns("p") },
    { kind: "createBoard", boardId: "mri-board", name: "MRI", organizationId: "mri", levelId: "story", columns: columns("m") },
    { kind: "createBoard", boardId: "ct-board", name: "CT", organizationId: "ct", levelId: "story", columns: columns("c") },
    { kind: "createBoard", boardId: "fin-board", name: "Finance", organizationId: "finance", levelId: "story", columns: columns("f") },
    { kind: "addWorkItem", workItemId: "triage", columnId: "p-todo", parentId: null, title: "AI triage" },
  ] satisfies Command[]) {
    await run(c);
  }
  const admin = await signIn(app, "admin", "admin pw");
  const account = async (username: string, organizationId: string, role: string) => {
    const created = await app.inject({
      method: "POST",
      url: `/v1/organizations/${organizationId}/local-accounts`,
      headers: as(admin),
      payload: { username, password: `${username} pw`, role, delegable: false },
    });
    return { token: await signIn(app, username), id: created.json().memberId as string };
  };
  const carl = await account("carl", "mri", "Contributor");
  const vic = await account("vic", "mri", "Viewer");
  const pat = await account("pat", "imaging", "Viewer");
  await run({ kind: "grant", grantId: "g-carl-ct", memberId: carl.id, organizationId: "ct", role: "Contributor", delegable: false });
  await run({ kind: "grant", grantId: "g-carl-imaging", memberId: carl.id, organizationId: "imaging", role: "Viewer", delegable: false });

  const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE") => (token: string, url: string, payload?: object, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> =>
    app.inject({ method, url, headers: { ...as(token), ...headers }, ...(payload === undefined ? {} : { payload }) });
  const api = { get: call("GET"), post: call("POST"), put: call("PUT"), patch: call("PATCH"), delete: call("DELETE") };
  /** Adds a Work Item as Carl and returns its identity. */
  const add = async (boardId: string, columnId: string, title: string, parentId?: string) => {
    const r = await api.post(carl.token, `/v1/boards/${boardId}/work-items`, { columnId, title, ...(parentId === undefined ? {} : { parentId }) });
    if (r.statusCode !== 201) throw new Error(`add ${title}: ${r.body}`);
    return r.json().id as string;
  };
  /** Moves a Work Item as Carl. */
  const move = (workItemId: string, columnId: string) => api.post(carl.token, `/v1/work-items/${workItemId}/move`, { columnId });
  /** Moves the clock on, keeping everyone signed in: Sessions would otherwise end after 12 idle hours. */
  const later = async (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
    await db.updateTable("tokens").set({ last_used_at: clock.now, expires_at: new Date(clock.now.getTime() + 7 * DAY) }).execute();
  };
  return { db, app, clock, later, run, api, add, move, root, adminId, admin, carl: carl.token, carlId: carl.id, vic: vic.token, vicId: vic.id, pat: pat.token, patId: pat.id };
}

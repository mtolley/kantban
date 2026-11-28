import type { Command } from "@kantban/domain";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import { runCommand } from "./commands/run-command.ts";
import { connect, type Db } from "./db/connect.ts";
import { readSnapshot } from "./db/store.ts";
import { announceBoardChanges, listenForBoardChanges, type BoardChanges } from "./live/board-changes.ts";
import { prepare } from "./start.ts";
import { freshDatabaseUrl } from "./test/database.ts";
import { identityProvider } from "./test/identity-provider.ts";

const HOUR = 60 * 60 * 1000;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Clock = { now: Date };

/** One replica: its own app, its own pool and its own LISTEN connection, serving over real HTTP. */
async function replica(url: string, clock: Clock, heartbeatMs = 30_000): Promise<{ app: FastifyInstance; db: Db; origin: string; changes: BoardChanges }> {
  const db = connect(url);
  const changes = await listenForBoardChanges(url);
  const app = buildApp({ db, now: () => clock.now, changes, heartbeatMs });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  cleanups.push(async () => {
    await app.close();
    await changes.close();
    await db.destroy();
  });
  return { app, db, origin, changes };
}

/**
 * An install with a Level Scheme (Initiative over Story), the Programme Board (Initiatives) in Imaging holding
 * "triage", and two Story Boards, MRI and CT. Carl contributes to MRI and CT and views Imaging; Vic views MRI.
 */
async function enterprise(heartbeatMs?: number) {
  const url = await freshDatabaseUrl();
  const clock: Clock = { now: new Date("2026-12-01T09:00:00Z") };
  const setupDb = connect(url);
  await prepare(setupDb, { adminUsername: "admin", adminPassword: "admin pw" }, () => clock.now);
  await setupDb.destroy();
  const one = await replica(url, clock, heartbeatMs);
  const { db, app } = one;
  const { rights } = await readSnapshot(db);
  const root = rights.organizations[0]!.id;
  const adminId = rights.systemAdministrators[0]!;
  const columns = (prefix: string) => [
    { id: `${prefix}-todo`, name: "To do", state: "Not Started" as const },
    { id: `${prefix}-doing`, name: "Doing", state: "In Progress" as const },
    { id: `${prefix}-done`, name: "Done", state: "Done" as const },
  ];
  const run = async (c: Command) => {
    const r = await runCommand(db, adminId, c, { at: clock.now });
    if (!r.ok) throw new Error(`${c.kind}: ${r.reason}`);
  };
  for (const c of [
    { kind: "defineLevelScheme", levelSchemeId: "scheme", organizationId: root, levels: [{ id: "initiative", name: "Initiative" }, { id: "story", name: "Story" }] },
    { kind: "createOrganization", organizationId: "imaging", parentId: root, name: "Imaging" },
    { kind: "createOrganization", organizationId: "mri", parentId: root, name: "MRI" },
    { kind: "createOrganization", organizationId: "ct", parentId: root, name: "CT" },
    { kind: "createBoard", boardId: "programme", name: "Programme", organizationId: "imaging", levelId: "initiative", columns: columns("p") },
    { kind: "createBoard", boardId: "mri-board", name: "MRI", organizationId: "mri", levelId: "story", columns: columns("m") },
    { kind: "createBoard", boardId: "ct-board", name: "CT", organizationId: "ct", levelId: "story", columns: columns("c") },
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
    return { token: await signIn(app, username, `${username} pw`), memberId: created.json().memberId as string };
  };
  const carl = await account("carl", "mri", "Contributor");
  const vic = await account("vic", "mri", "Viewer");
  await run({ kind: "grant", grantId: "g-carl-ct", memberId: carl.memberId, organizationId: "ct", role: "Contributor", delegable: false });
  await run({ kind: "grant", grantId: "g-carl-imaging", memberId: carl.memberId, organizationId: "imaging", role: "Viewer", delegable: false });
  return { url, clock, ...one, run, admin, carl: carl.token, vic: vic.token, vicId: vic.memberId };
}

type App = FastifyInstance;
const signIn = async (app: App, username: string, password: string) =>
  (await app.inject({ method: "POST", url: "/v1/session", payload: { username, password } })).json().token as string;
const as = (token: string) => ({ authorization: `Bearer ${token}` });
const add = async (app: App, token: string, boardId: string, columnId: string, title: string, parentId?: string) => {
  const r = await app.inject({
    method: "POST",
    url: `/v1/boards/${boardId}/work-items`,
    headers: as(token),
    payload: { columnId, title, ...(parentId === undefined ? {} : { parentId }) },
  });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
};
const move = (app: App, token: string, workItemId: string, columnId: string) =>
  app.inject({ method: "POST", url: `/v1/work-items/${workItemId}/move`, headers: as(token), payload: { columnId } });
const latestPosition = async (db: Db) =>
  Number((await db.selectFrom("history").select((eb) => eb.fn.max("id").as("id")).executeTakeFirstOrThrow()).id);

type ServerEvent = { event: string; data: unknown };

/** Reads a Server-Sent Events stream as a client would: with fetch, sending the bearer token. */
async function subscribe(origin: string, boardId: string, token?: string) {
  const controller = new AbortController();
  const response = await fetch(`${origin}/v1/boards/${boardId}/events`, {
    headers: token === undefined ? {} : as(token),
    signal: controller.signal,
  });
  const events: ServerEvent[] = [];
  let heartbeats = 0;
  let ended = false;
  let wake = () => {};
  cleanups.push(async () => controller.abort());
  if (response.ok && response.body !== null) {
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of response.body!) {
          buffer += decoder.decode(chunk, { stream: true });
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (block.startsWith(":")) {
              heartbeats++;
              continue;
            }
            const field = (name: string) => block.split("\n").find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2);
            events.push({ event: field("event") ?? "message", data: JSON.parse(field("data") ?? "null") });
          }
          wake();
        }
      } catch {
        // aborted by the test
      }
      ended = true;
      wake();
    })();
  }
  const waitFor = async <T,>(ready: () => T | undefined, what: string, ms = 5_000): Promise<T> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = ready();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}; saw ${JSON.stringify(events)}`);
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 20);
      });
    }
  };
  let read = 0;
  const stream = {
    status: response.status,
    contentType: response.headers.get("content-type"),
    /** The next event, waiting for it. */
    next: (ms?: number) => waitFor(() => (read < events.length ? events[read++] : undefined), "the next event", ms),
    /** True if no event arrives within `ms`. */
    quiet: async (ms: number) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return read === events.length;
    },
    heartbeats: () => heartbeats,
    waitForHeartbeats: (count: number) => waitFor(() => (heartbeats >= count ? true : undefined), `${count} heartbeats`),
    closed: () => waitFor(() => (ended ? true : undefined), "the stream to close"),
  };
  if (response.ok) expect(await stream.next()).toEqual({ event: "ready", data: {} });
  return stream;
}

describe("Opening a Board's event stream", () => {
  test("needs a Session", async () => {
    const { origin } = await enterprise();
    expect((await subscribe(origin, "mri-board")).status).toBe(401);
  });

  test("a Board the Member cannot see does not exist for them", async () => {
    const { origin, vic } = await enterprise();
    const [hidden, missing] = [await subscribe(origin, "ct-board", vic), await subscribe(origin, "nowhere", vic)];
    expect([hidden.status, missing.status]).toEqual([404, 404]);
  });

  test("opens as Server-Sent Events, starting with ready", async () => {
    const { origin, vic } = await enterprise();
    const stream = await subscribe(origin, "mri-board", vic);
    expect([stream.status, stream.contentType]).toEqual([200, "text/event-stream"]);
  });
});

describe("What notifies a Board", () => {
  test("a committed change on it, carrying the History position it reflects", async () => {
    const { app, db, origin, carl, vic } = await enterprise();
    const stream = await subscribe(origin, "mri-board", vic);
    await add(app, carl, "mri-board", "m-todo", "Book slots");
    expect(await stream.next()).toEqual({ event: "changed", data: { position: await latestPosition(db) } });
  });

  test("each kind of change to its Work Items: move, reorder, edit, Owners, archive", async () => {
    const { app, origin, carl, vic, run, vicId } = await enterprise();
    const first = await add(app, carl, "mri-board", "m-todo", "First");
    const second = await add(app, carl, "mri-board", "m-todo", "Second");
    const stream = await subscribe(origin, "mri-board", vic);
    const changes: (() => Promise<unknown>)[] = [
      () => move(app, carl, first, "m-doing"),
      () => app.inject({ method: "POST", url: `/v1/work-items/${second}/reorder`, headers: as(carl), payload: { beforeWorkItemId: null } }),
      () => app.inject({ method: "PATCH", url: `/v1/work-items/${second}`, headers: as(carl), payload: { title: "Renamed" } }),
      () => run({ kind: "addOwner", workItemId: second, memberId: vicId }),
      () => run({ kind: "archiveWorkItem", workItemId: second }),
    ];
    for (const change of changes) {
      await change();
      expect((await stream.next()).event).toBe("changed");
    }
  });

  test("a change to its Columns or WIP Limits", async () => {
    const { origin, vic, run } = await enterprise();
    const stream = await subscribe(origin, "mri-board", vic);
    await run({ kind: "renameColumn", columnId: "m-doing", name: "In flight" });
    expect((await stream.next()).event).toBe("changed");
    await run({ kind: "setWipLimit", boardId: "mri-board", columnId: "m-doing", limit: 2 });
    expect((await stream.next()).event).toBe("changed");
  });

  test("a hand-over notifies both Boards", async () => {
    const { app, origin, carl, run } = await enterprise();
    const story = await add(app, carl, "mri-board", "m-todo", "Book slots");
    const [mri, ct] = [await subscribe(origin, "mri-board", carl), await subscribe(origin, "ct-board", carl)];
    await run({ kind: "moveWorkItemToBoard", workItemId: story, boardId: "ct-board" });
    expect([(await mri.next()).event, (await ct.next()).event]).toEqual(["changed", "changed"]);
  });

  test("a change to a parent elsewhere, whose summary its cards show", async () => {
    const { app, origin, carl, vic, run } = await enterprise();
    await add(app, carl, "mri-board", "m-todo", "Book slots", "triage");
    const stream = await subscribe(origin, "mri-board", vic);
    await run({ kind: "editWorkItem", workItemId: "triage", title: "AI triage, phase 1" });
    expect((await stream.next()).event).toBe("changed");
  });

  test("a child moving that drags its parent's derived State notifies the parent's Board", async () => {
    const { app, origin, carl } = await enterprise();
    const story = await add(app, carl, "mri-board", "m-todo", "Book slots", "triage");
    const programme = await subscribe(origin, "programme", carl);
    await move(app, carl, story, "m-doing");
    expect((await programme.next()).event).toBe("changed");
  });

  test("not a change on another Board, nor a refused or repeated command", async () => {
    const { app, db, origin, carl, vic } = await enterprise();
    const stream = await subscribe(origin, "mri-board", vic);
    await add(app, carl, "ct-board", "c-todo", "Elsewhere");
    // Vic may not add Work Items: the domain refuses, and nothing is committed.
    await app.inject({ method: "POST", url: "/v1/boards/mri-board/work-items", headers: as(vic), payload: { columnId: "m-todo", title: "No" } });
    const once = { ...as(carl), "idempotency-key": "k1" };
    await app.inject({ method: "POST", url: "/v1/boards/mri-board/work-items", headers: once, payload: { columnId: "m-todo", title: "Once" } });
    const position = await latestPosition(db);
    expect(await stream.next()).toEqual({ event: "changed", data: { position } });
    await app.inject({ method: "POST", url: "/v1/boards/mri-board/work-items", headers: once, payload: { columnId: "m-todo", title: "Once" } });
    expect(await stream.quiet(300)).toBe(true);
  });
});

describe("Across replicas", () => {
  test("a change made through one replica reaches a subscriber on another", async () => {
    const { url, clock, app, carl, vic } = await enterprise();
    const other = await replica(url, clock);
    const stream = await subscribe(other.origin, "mri-board", vic);
    await add(app, carl, "mri-board", "m-todo", "Book slots");
    expect((await stream.next()).event).toBe("changed");
  });

  test("a replica that loses its LISTEN connection reconnects and tells every subscriber to catch up", async () => {
    const { app, db, origin, carl, vic } = await enterprise();
    const stream = await subscribe(origin, "mri-board", vic);
    await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'LISTEN%'`.execute(db);
    expect(await stream.next()).toEqual({ event: "changed", data: { position: null } });
    await add(app, carl, "mri-board", "m-todo", "After the drop");
    expect(await stream.next()).toEqual({ event: "changed", data: { position: await latestPosition(db) } });
  });

  test("a change touching more Boards than one announcement can hold reaches them all", async () => {
    const { db, changes } = await enterprise();
    const boards = Array.from({ length: 400 }, (_, i) => `board-${String(i).padStart(40, "0")}`);
    const heard = new Set<string>();
    for (const board of boards) changes.subscribe(board, (position) => position === 7 && heard.add(board));
    await db.transaction().execute((tx) => announceBoardChanges(tx, boards, 7));
    await expect.poll(() => heard.size).toBe(400);
  });
});

describe("Access ending mid-stream", () => {
  test("losing sight of the Board ends the stream at the next change", async () => {
    const { app, origin, carl, vic, admin } = await enterprise();
    const stream = await subscribe(origin, "mri-board", vic);
    const tree = (await app.inject({ method: "GET", url: "/v1/organizations", headers: as(vic) })).json();
    const grantId = tree.flatMap((o: { myGrants: { id: string }[] }) => o.myGrants)[0].id as string;
    expect((await app.inject({ method: "DELETE", url: `/v1/grants/${grantId}`, headers: as(admin) })).statusCode).toBe(204);
    await add(app, carl, "mri-board", "m-todo", "Unseen");
    expect(await stream.next()).toEqual({ event: "accessEnded", data: {} });
    await stream.closed();
  });

  test("signing out ends the stream at the next heartbeat", async () => {
    const { app, origin, vic } = await enterprise(50);
    const stream = await subscribe(origin, "mri-board", vic);
    await stream.waitForHeartbeats(1);
    await app.inject({ method: "DELETE", url: "/v1/session", headers: as(vic) });
    expect(await stream.next()).toEqual({ event: "accessEnded", data: {} });
    await stream.closed();
  });

  test("a stream begun through the identity provider ends when the identity provider refuses to re-confirm it", async () => {
    const { app, db, origin, clock, admin } = await enterprise(50);
    const idp = await identityProvider();
    cleanups.push(idp.close);
    const put = (url: string, payload: object) => app.inject({ method: "PUT", url, headers: as(admin), payload });
    await put("/v1/install/identity-provider", { issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, redirectUri: "https://kantban.example.test/sign-in/callback" });
    await put("/v1/install/login-mode", { mode: "oidc" });
    await app.inject({ method: "POST", url: "/v1/organizations/mri/grants", headers: as(admin), payload: { email: "nina@example.test", role: "Viewer", delegable: false } });
    idp.person("sub-nina", { email: "nina@example.test" });
    const started = (await app.inject({ method: "POST", url: "/v1/session/oidc/start" })).json();
    const nina = (await app.inject({ method: "POST", url: "/v1/session/oidc", payload: idp.signIn(started.authorizationUrl, "sub-nina") })).json().token;
    const stream = await subscribe(origin, "mri-board", nina);
    idp.person("sub-nina", { disabled: true });
    clock.now = new Date(clock.now.getTime() + HOUR + 1000);
    // Keep the Session from idling out: only the identity provider's refusal should end the stream.
    await db.updateTable("tokens").set({ last_used_at: clock.now }).execute();
    expect(await stream.next()).toEqual({ event: "accessEnded", data: {} });
  });

  test("heartbeats do not keep an idle Session alive", async () => {
    const { origin, clock, vic } = await enterprise(50);
    const signedInAt = clock.now.getTime();
    const stream = await subscribe(origin, "mri-board", vic);
    clock.now = new Date(signedInAt + 11 * HOUR);
    await stream.waitForHeartbeats(stream.heartbeats() + 3);
    expect(await stream.quiet(0)).toBe(true);
    // Had the heartbeats counted as use, the Session would now be only an hour idle.
    clock.now = new Date(signedInAt + 12 * HOUR + 60_000);
    expect(await stream.next()).toEqual({ event: "accessEnded", data: {} });
  });
});

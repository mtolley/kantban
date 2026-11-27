import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import type { Db } from "./db/connect.ts";
import { readHistory, readSnapshot } from "./db/store.ts";
import { prepare } from "./start.ts";
import { freshDatabase } from "./test/database.ts";

const HOUR = 60 * 60 * 1000;
const admin = { username: "admin", password: "correct horse battery staple" };

/** A freshly installed kantban with a clock the test controls. */
async function installed() {
  const db = await freshDatabase();
  const clock = { now: new Date("2026-12-01T09:00:00Z") };
  await prepare(db, { adminUsername: admin.username, adminPassword: admin.password }, () => clock.now);
  const app = buildApp({ db, now: () => clock.now });
  opened.push({ app, db });
  return { db, app, clock };
}
const opened: { app: FastifyInstance; db: Db }[] = [];
afterEach(async () => {
  for (const { app, db } of opened.splice(0)) {
    await app.close();
    await db.destroy();
  }
});

type App = FastifyInstance;
const signIn = (app: App, username: string, password: string, address = "10.0.0.1") =>
  app.inject({ method: "POST", url: "/v1/session", payload: { username, password }, remoteAddress: address });
const tokenOf = async (app: App, username: string, password: string) => (await signIn(app, username, password)).json().token as string;
const as = (token: string) => ({ authorization: `Bearer ${token}` });
const whoAmI = (app: App, token: string) => app.inject({ method: "GET", url: "/v1/session", headers: as(token) });

async function createAccount(app: App, token: string, username: string, password: string) {
  const rootId = (await readSnapshot(opened.at(-1)!.db)).rights.organizations.find((o) => o.parentId === null)!.id;
  const response = await app.inject({
    method: "POST",
    url: `/v1/organizations/${rootId}/local-accounts`,
    headers: as(token),
    payload: { username, password, role: "Contributor", delegable: false },
  });
  return response;
}

describe("Installing", () => {
  test("the first start creates a System Administrator who can sign in", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    expect((await whoAmI(app, token)).json()).toMatchObject({ username: "admin", systemAdministrator: true });
  });

  test("the first start refuses to run without an administrator", async () => {
    const db = await freshDatabase();
    await expect(prepare(db, {}, () => new Date())).rejects.toThrow(/KANTBAN_ADMIN_USERNAME/);
    await db.destroy();
  });

  test("later starts ignore the administrator settings", async () => {
    const { db, app } = await installed();
    await prepare(db, { adminUsername: "admin", adminPassword: "something else entirely" }, () => new Date());
    expect((await signIn(app, "admin", admin.password)).statusCode).toBe(201);
  });
});

describe("Signing in and out", () => {
  test("a wrong password and an unknown username get the same answer", async () => {
    const { app } = await installed();
    const [wrong, unknown] = [await signIn(app, "admin", "nope"), await signIn(app, "nobody", "nope")];
    expect([wrong.statusCode, unknown.statusCode, wrong.json()]).toEqual([401, 401, unknown.json()]);
  });

  test("usernames are not case-sensitive", async () => {
    const { app } = await installed();
    expect((await signIn(app, "ADMIN", admin.password)).statusCode).toBe(201);
  });

  test("requests without a valid token are refused", async () => {
    const { app } = await installed();
    expect([
      (await app.inject({ method: "GET", url: "/v1/session" })).statusCode,
      (await whoAmI(app, "not-a-token")).statusCode,
    ]).toEqual([401, 401]);
  });

  test("signing out ends the Session", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    await app.inject({ method: "DELETE", url: "/v1/session", headers: as(token) });
    expect((await whoAmI(app, token)).statusCode).toBe(401);
  });

  test("a Session ends after 12 hours unused, but use keeps it alive", async () => {
    const { app, clock } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    clock.now = new Date(clock.now.getTime() + 11 * HOUR);
    const stillAlive = (await whoAmI(app, token)).statusCode;
    clock.now = new Date(clock.now.getTime() + 11 * HOUR);
    const keptAlive = (await whoAmI(app, token)).statusCode;
    clock.now = new Date(clock.now.getTime() + 13 * HOUR);
    expect([stillAlive, keptAlive, (await whoAmI(app, token)).statusCode]).toEqual([200, 200, 401]);
  });

  test("a Session ends after 7 days however much it is used", async () => {
    const { app, clock } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    for (let hours = 10; hours <= 7 * 24; hours += 10) {
      clock.now = new Date(new Date("2026-12-01T09:00:00Z").getTime() + hours * HOUR);
      await whoAmI(app, token);
    }
    clock.now = new Date(new Date("2026-12-01T09:00:00Z").getTime() + 7 * 24 * HOUR + HOUR);
    expect((await whoAmI(app, token)).statusCode).toBe(401);
  });
});

describe("Lockout", () => {
  test("three wrong passwords from one address lock that address out for 30 minutes", async () => {
    const { app, clock } = await installed();
    for (let i = 0; i < 3; i++) await signIn(app, "admin", "wrong");
    const locked = await signIn(app, "admin", admin.password);
    const elsewhere = await signIn(app, "admin", admin.password, "10.0.0.2");
    clock.now = new Date(clock.now.getTime() + 31 * 60 * 1000);
    const later = await signIn(app, "admin", admin.password);
    expect([locked.statusCode, elsewhere.statusCode, later.statusCode]).toEqual([429, 201, 201]);
  });

  test("a successful sign-in clears earlier failures", async () => {
    const { app } = await installed();
    await signIn(app, "admin", "wrong");
    await signIn(app, "admin", "wrong");
    await signIn(app, "admin", admin.password);
    await signIn(app, "admin", "wrong");
    expect((await signIn(app, "admin", admin.password)).statusCode).toBe(201);
  });
});

describe("Local Accounts", () => {
  test("an administrator creates a Local Account that can sign in with the Grant it was given", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const created = await createAccount(app, token, "ed", "ed's password");
    const edToken = await tokenOf(app, "ed", "ed's password");
    expect([created.statusCode, (await whoAmI(app, edToken)).json()]).toMatchObject([201, { username: "ed", systemAdministrator: false }]);
  });

  test("no password or hash ever reaches History", async () => {
    const { app, db } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    await createAccount(app, token, "ed", "ed's very secret password");
    const history = JSON.stringify(await readHistory(db));
    expect([history.includes("secret"), history.includes("argon2"), history.includes("localAccountCreated")]).toEqual([false, false, true]);
  });

  test("an empty password is refused", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    expect((await createAccount(app, token, "ed", "")).statusCode).toBe(400);
  });

  test("the domain's rules apply: a Member without a Delegable Grant cannot create accounts", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    await createAccount(app, token, "ed", "ed's password");
    const edToken = await tokenOf(app, "ed", "ed's password");
    expect((await createAccount(app, edToken, "fay", "fay's password")).statusCode).toBe(403);
  });

  test("a Member can change their own password", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const changed = await app.inject({
      method: "PUT",
      url: "/v1/session/password",
      headers: as(token),
      payload: { currentPassword: admin.password, newPassword: "a new one" },
    });
    expect([changed.statusCode, (await signIn(app, "admin", admin.password)).statusCode, (await signIn(app, "admin", "a new one")).statusCode]).toEqual([
      204, 401, 201,
    ]);
  });

  test("resetting a password ends the Member's Sessions and lets the new password in", async () => {
    const { app, db } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const memberId = (await createAccount(app, token, "ed", "old password")).json().memberId as string;
    const edToken = await tokenOf(app, "ed", "old password");
    const reset = await app.inject({ method: "POST", url: `/v1/members/${memberId}/password-reset`, headers: as(token), payload: { password: "new password" } });
    expect([reset.statusCode, (await whoAmI(app, edToken)).statusCode, (await signIn(app, "ed", "new password")).statusCode]).toEqual([204, 401, 201]);
    expect((await readHistory(db)).map((h) => h.kind)).toContain("localAccountReset");
  });

  test("disabling a Local Account offboards its Member and ends their Sessions", async () => {
    const { app, db } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const memberId = (await createAccount(app, token, "ed", "ed's password")).json().memberId as string;
    const edToken = await tokenOf(app, "ed", "ed's password");
    const disabled = await app.inject({ method: "POST", url: `/v1/members/${memberId}/disable`, headers: as(token) });
    const grantsLeft = (await readSnapshot(db)).rights.grants.filter((g) => g.memberId === memberId);
    expect([disabled.statusCode, (await whoAmI(app, edToken)).statusCode, (await signIn(app, "ed", "ed's password")).statusCode, grantsLeft]).toEqual([
      204, 401, 401, [],
    ]);
  });
});

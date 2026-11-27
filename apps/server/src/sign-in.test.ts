import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import type { Db } from "./db/connect.ts";
import { readHistory, readSnapshot } from "./db/store.ts";
import { issueSession } from "./tokens.ts";
import { prepare } from "./start.ts";
import { freshDatabase } from "./test/database.ts";

const HOUR = 60 * 60 * 1000;
const admin = { username: "admin", password: "correct horse battery staple" };

/** A freshly installed kantban with a clock the test controls. */
async function installed(options: { trustedProxies?: string[] } = {}) {
  const db = await freshDatabase();
  const clock = { now: new Date("2026-12-01T09:00:00Z") };
  await prepare(db, { adminUsername: admin.username, adminPassword: admin.password }, () => clock.now);
  const app = buildApp({ db, now: () => clock.now, ...options });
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

describe("Review fixes", () => {
  test("#1, #7: missing, empty or non-text passwords are a 400, never a crash", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const codes = [
      (await app.inject({ method: "POST", url: "/v1/session", payload: { username: "admin" } })).statusCode,
      (await signIn(app, "admin", "")).statusCode,
      (await app.inject({ method: "POST", url: "/v1/session", payload: { username: "admin", password: 123 } })).statusCode,
      (await app.inject({ method: "PUT", url: "/v1/session/password", headers: as(token), payload: { newPassword: "x" } })).statusCode,
    ];
    expect(codes).toEqual([400, 400, 400, 400]);
  });

  test("#2: guesses sent all at once still get only three tries", async () => {
    const { app } = await installed();
    const answers = await Promise.all(Array.from({ length: 10 }, () => signIn(app, "admin", "wrong")));
    const codes = answers.map((a) => a.statusCode).sort();
    expect(codes).toEqual([401, 401, 401, 429, 429, 429, 429, 429, 429, 429]);
  });

  test("#3: a token of a disabled account never works, however it came about", async () => {
    const { app, db, clock } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const memberId = (await createAccount(app, token, "ed", "ed's password")).json().memberId as string;
    await app.inject({ method: "POST", url: `/v1/members/${memberId}/disable`, headers: as(token) });
    // As if a sign-in had raced the disable and issued its token just after.
    const late = await issueSession(db, memberId, clock.now);
    expect((await whoAmI(app, late)).statusCode).toBe(401);
  });

  test("#3: a sign-in racing a password reset never leaves the old password with a working Session", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const memberId = (await createAccount(app, token, "ed", "password 0")).json().memberId as string;
    for (let round = 1; round <= 5; round++) {
      const [signedIn] = await Promise.all([
        signIn(app, "ed", `password ${round - 1}`, `10.1.0.${round}`),
        app.inject({ method: "POST", url: `/v1/members/${memberId}/password-reset`, headers: as(token), payload: { password: `password ${round}` } }),
      ]);
      if (signedIn.statusCode === 201) expect((await whoAmI(app, signedIn.json().token)).statusCode).toBe(401);
    }
  });

  test("#4: an Organization Administrator who may reset an account may also disable it", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const rootId = (await readSnapshot(opened.at(-1)!.db)).rights.organizations[0]!.id;
    await app.inject({
      method: "POST",
      url: `/v1/organizations/${rootId}/local-accounts`,
      headers: as(token),
      payload: { username: "olga", password: "olga's password", role: "Organization Administrator", delegable: true },
    });
    const olga = await tokenOf(app, "olga", "olga's password");
    const ed = (await createAccount(app, olga, "ed", "ed's password")).json().memberId as string;
    expect((await app.inject({ method: "POST", url: `/v1/members/${ed}/disable`, headers: as(olga) })).statusCode).toBe(204);
  });

  test("#5: the only System Administrator cannot disable themselves", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const me = (await whoAmI(app, token)).json().memberId as string;
    expect([(await app.inject({ method: "POST", url: `/v1/members/${me}/disable`, headers: as(token) })).statusCode, (await whoAmI(app, token)).statusCode]).toEqual([
      403, 200,
    ]);
  });

  test("#8: changing your password ends your other Sessions but keeps this one", async () => {
    const { app } = await installed();
    const here = await tokenOf(app, "admin", admin.password);
    const elsewhere = await tokenOf(app, "admin", admin.password);
    await app.inject({ method: "PUT", url: "/v1/session/password", headers: as(here), payload: { currentPassword: admin.password, newPassword: "fresh" } });
    expect([(await whoAmI(app, here)).statusCode, (await whoAmI(app, elsewhere)).statusCode]).toEqual([200, 401]);
  });

  test("#8: wrong current passwords count towards the lockout", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const change = (currentPassword: string) =>
      app.inject({ method: "PUT", url: "/v1/session/password", headers: as(token), payload: { currentPassword, newPassword: "fresh" }, remoteAddress: "10.0.0.1" });
    for (let i = 0; i < 3; i++) await change("guess");
    expect((await change(admin.password)).statusCode).toBe(429);
  });

  test("#10: behind a trusted proxy, lockout applies to the real client address", async () => {
    const { app } = await installed({ trustedProxies: ["10.9.9.9"] });
    const viaProxy = (password: string, client: string) =>
      app.inject({
        method: "POST",
        url: "/v1/session",
        payload: { username: "admin", password },
        remoteAddress: "10.9.9.9",
        headers: { "x-forwarded-for": client },
      });
    for (let i = 0; i < 3; i++) await viaProxy("wrong", "203.0.113.1");
    expect([(await viaProxy(admin.password, "203.0.113.1")).statusCode, (await viaProxy(admin.password, "203.0.113.2")).statusCode]).toEqual([429, 201]);
  });
});

describe("Refusals become the right HTTP status", () => {
  test("a taken username is a conflict, and creating where you may not is forbidden", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    await createAccount(app, token, "ed", "ed's password");
    const edToken = await tokenOf(app, "ed", "ed's password");
    expect([(await createAccount(app, token, "ED", "x")).statusCode, (await createAccount(app, edToken, "fay", "x")).statusCode]).toEqual([409, 403]);
  });

  test("resetting an account that does not exist is not found", async () => {
    const { app } = await installed();
    const token = await tokenOf(app, "admin", admin.password);
    const reset = await app.inject({ method: "POST", url: "/v1/members/nobody/password-reset", headers: as(token), payload: { password: "x" } });
    expect([reset.statusCode, reset.json()]).toEqual([404, { error: "That Member has no Local Account", refusal: "notFound" }]);
  });
});

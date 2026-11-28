import { afterEach, describe, expect, test } from "vitest";
import { closeEnterprises, enterprise, HOUR, signIn } from "./test/enterprise.ts";
import { identityProvider } from "./test/identity-provider.ts";

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  await closeEnterprises();
  for (const close of closing.splice(0)) await close();
});

type E = Awaited<ReturnType<typeof enterprise>>;
type Idp = Awaited<ReturnType<typeof identityProvider>>;
const REDIRECT = "https://kantban.example.test/sign-in/callback";

async function withIdentityProvider() {
  const e = await enterprise();
  const idp = await identityProvider();
  closing.push(idp.close);
  const settings = { issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, redirectUri: REDIRECT };
  const configured = await e.api.put(e.admin, "/v1/install/identity-provider", settings);
  if (configured.statusCode !== 204) throw new Error(configured.body);
  return { e, idp, settings };
}

/** An install already in OIDC Login Mode, switched without migrating anyone. */
async function oidcInstall() {
  const all = await withIdentityProvider();
  const switched = await all.e.api.put(all.e.admin, "/v1/install/login-mode", { mode: "oidc" });
  if (switched.statusCode !== 200) throw new Error(switched.body);
  return all;
}

/** The whole sign-in: start at kantban, authenticate at the identity provider, finish at kantban. */
async function oidcSignIn(e: E, idp: Idp, subject: string) {
  const started = (await e.app.inject({ method: "POST", url: "/v1/session/oidc/start" })).json();
  const back = idp.signIn(started.authorizationUrl, subject);
  return e.app.inject({ method: "POST", url: "/v1/session/oidc", payload: back });
}
const organizationsSeenBy = async (e: E, token: string) => (await e.api.get(token, "/v1/organizations")).json().map((o: { name: string }) => o.name).sort();

describe("Configuring sign-in", () => {
  test("anyone can ask the Login Mode, which starts as Local", async () => {
    const e = await enterprise();
    expect((await e.app.inject({ method: "GET", url: "/v1/login-mode" })).json()).toEqual({ mode: "local", evaluation: false });
  });

  test("a System Administrator sets the identity provider; its secret is never shown again", async () => {
    const { e, idp } = await withIdentityProvider();
    const install = await e.api.get(e.admin, "/v1/install");
    expect([install.json(), install.body.includes(idp.clientSecret)]).toEqual([
      { loginMode: "local", identityProvider: { issuer: idp.issuer, clientId: idp.clientId, redirectUri: REDIRECT, scopes: "openid email profile" } },
      false,
    ]);
  });

  test("only a System Administrator may see or change the install", async () => {
    const { e, settings } = await withIdentityProvider();
    expect([
      (await e.api.get(e.carl, "/v1/install")).statusCode,
      (await e.api.put(e.carl, "/v1/install/identity-provider", settings)).statusCode,
      (await e.api.put(e.carl, "/v1/install/login-mode", { mode: "oidc" })).statusCode,
    ]).toEqual([403, 403, 403]);
  });

  test("an identity provider that cannot be reached is refused", async () => {
    const { e, settings } = await withIdentityProvider();
    expect((await e.api.put(e.admin, "/v1/install/identity-provider", { ...settings, issuer: "http://127.0.0.1:1" })).statusCode).toBe(422);
  });

  test("OIDC Login Mode needs an identity provider first", async () => {
    const e = await enterprise();
    expect((await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc" })).statusCode).toBe(409);
  });

  test("the identity provider and each change of Login Mode are recorded in History", async () => {
    const { e } = await oidcInstall();
    const kinds = (await e.db.selectFrom("history").select("kind").where("kind", "in", ["identityProviderSet", "loginModeChanged"]).orderBy("id").execute()).map((h) => h.kind);
    expect(kinds).toEqual(["identityProviderSet", "loginModeChanged"]);
  });
});

describe("Signing in through the identity provider", () => {
  test("someone new signs in and gets a Session, but sees nothing until they hold a Grant", async () => {
    const { e, idp } = await oidcInstall();
    idp.person("sub-nina", { email: "nina@example.test", name: "Nina Patel" });
    const signedIn = await oidcSignIn(e, idp, "sub-nina");
    const { token, memberId } = signedIn.json();
    const session = (await e.api.get(token, "/v1/session")).json();
    expect([signedIn.statusCode, session, await organizationsSeenBy(e, token)]).toEqual([
      201,
      { memberId, name: "Nina Patel", username: null, systemAdministrator: false, loginMethod: "oidc" },
      [],
    ]);
  });

  test("a Grant made by email is theirs when they first sign in", async () => {
    const { e, idp } = await oidcInstall();
    const granted = await e.api.post(e.admin, "/v1/organizations/mri/grants", { email: "Nina@Example.test", role: "Viewer", delegable: false });
    idp.person("sub-nina", { email: "nina@example.test", name: "Nina Patel" });
    const { token } = (await oidcSignIn(e, idp, "sub-nina")).json();
    expect([granted.statusCode, await organizationsSeenBy(e, token)]).toEqual([201, ["MRI"]]);
  });

  test("an unverified email claims nobody's Grants", async () => {
    const { e, idp } = await oidcInstall();
    await e.api.post(e.admin, "/v1/organizations/mri/grants", { email: "nina@example.test", role: "Viewer", delegable: false });
    idp.person("sub-impostor", { email: "nina@example.test", emailVerified: false });
    const { token } = (await oidcSignIn(e, idp, "sub-impostor")).json();
    expect(await organizationsSeenBy(e, token)).toEqual([]);
  });

  test("signing in first with an unverified email does not capture a Grant made to that email later", async () => {
    const { e, idp } = await oidcInstall();
    idp.person("sub-impostor", { email: "cfo@example.test", emailVerified: false });
    const impostor = (await oidcSignIn(e, idp, "sub-impostor")).json().token;
    await e.api.post(e.admin, "/v1/organizations/mri/grants", { email: "cfo@example.test", role: "Viewer", delegable: false });
    idp.person("sub-cfo", { email: "cfo@example.test" });
    const cfo = (await oidcSignIn(e, idp, "sub-cfo")).json().token;
    expect([await organizationsSeenBy(e, impostor), await organizationsSeenBy(e, cfo)]).toEqual([[], ["MRI"]]);
  });

  test("they are the same Member each time, even if their email changes at the identity provider", async () => {
    const { e, idp } = await oidcInstall();
    idp.person("sub-nina", { email: "nina@example.test" });
    const first = (await oidcSignIn(e, idp, "sub-nina")).json().memberId;
    idp.person("sub-nina", { email: "nina.patel@example.test" });
    expect((await oidcSignIn(e, idp, "sub-nina")).json().memberId).toBe(first);
  });

  test("a sign-in can be finished only once, and only with the state it started with", async () => {
    const { e, idp } = await oidcInstall();
    idp.person("sub-nina", { email: "nina@example.test" });
    const start = async () => (await e.app.inject({ method: "POST", url: "/v1/session/oidc/start" })).json();
    const finish = (payload: object) => e.app.inject({ method: "POST", url: "/v1/session/oidc", payload });
    const started = (await start()).authorizationUrl;
    const back = idp.signIn(started, "sub-nina");
    // A second, unused code for the same sign-in: only kantban's own record of the state can refuse it.
    const again = idp.signIn(started, "sub-nina");
    const other = idp.signIn((await start()).authorizationUrl, "sub-nina");
    expect([
      (await finish({ code: other.code, state: "made-up" })).statusCode,
      (await finish(back)).statusCode,
      (await finish(back)).statusCode,
      (await finish(again)).statusCode,
    ]).toEqual([401, 201, 401, 401]);
  });

  test("an ID token for another client, or answering another sign-in, is refused", async () => {
    const { e, idp } = await oidcInstall();
    idp.person("sub-nina", { email: "nina@example.test" });
    idp.faults.audience = "someone-else";
    const wrongAudience = (await oidcSignIn(e, idp, "sub-nina")).statusCode;
    delete idp.faults.audience;
    idp.faults.nonce = "replayed";
    expect([wrongAudience, (await oidcSignIn(e, idp, "sub-nina")).statusCode]).toEqual([401, 401]);
  });

  test("is refused in Local Login Mode", async () => {
    const { e } = await withIdentityProvider();
    expect((await e.app.inject({ method: "POST", url: "/v1/session/oidc/start" })).statusCode).toBe(409);
  });
});

describe("Local Accounts in OIDC Login Mode", () => {
  test("only System Administrators' still work, and no new ones can be created", async () => {
    const { e } = await oidcInstall();
    const local = (username: string) => e.app.inject({ method: "POST", url: "/v1/session", payload: { username, password: `${username} pw` } });
    const created = await e.api.post(e.admin, "/v1/organizations/mri/local-accounts", { username: "new", password: "pw", role: "Viewer", delegable: false });
    expect([(await local("admin")).statusCode, (await local("carl")).statusCode, created.statusCode]).toEqual([201, 401, 409]);
  });

  test("switching ends the Sessions of everyone but System Administrators", async () => {
    const { e } = await oidcInstall();
    expect([(await e.api.get(e.carl, "/v1/session")).statusCode, (await e.api.get(e.admin, "/v1/session")).statusCode]).toEqual([401, 200]);
  });

  test("a Grant by email is refused in Local Login Mode", async () => {
    const e = await enterprise();
    expect((await e.api.post(e.admin, "/v1/organizations/mri/grants", { email: "nina@example.test", role: "Viewer", delegable: false })).statusCode).toBe(409);
  });
});

describe("The one-time migration from Local to OIDC", () => {
  test("a Local Account matched by email becomes the same Member, with their Grants, Ownership and History", async () => {
    const { e, idp } = await withIdentityProvider();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    await e.api.post(e.carl, `/v1/work-items/${story}/owners`, { memberId: e.carlId });
    const switched = await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc", emails: { carl: "carl@example.test" } });
    // Matched or not, the Session from his password ends: he signs in afresh through the identity provider.
    expect((await e.api.get(e.carl, "/v1/session")).statusCode).toBe(401);
    idp.person("sub-carl", { email: "carl@example.test", name: "Carl Jones" });
    const { token, memberId } = (await oidcSignIn(e, idp, "sub-carl")).json();
    const detail = (await e.api.get(token, `/v1/work-items/${story}`)).json();
    const history = (await e.api.get(token, `/v1/work-items/${story}/history`)).json();
    expect([switched.json(), memberId, await organizationsSeenBy(e, token), detail.details.owners, history[0].actor]).toEqual([
      { mode: "oidc", migrated: [{ username: "carl", email: "carl@example.test" }], unmatched: ["pat", "vic"] },
      e.carlId,
      ["CT", "Imaging", "MRI"],
      [{ id: e.carlId, name: "Carl Jones" }],
      { id: e.carlId, name: "Carl Jones" },
    ]);
  });

  test("System Administrators keep their Local Accounts and are not migrated", async () => {
    const { e } = await withIdentityProvider();
    const switched = await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc", emails: { admin: "admin@example.test" } });
    expect([switched.json().migrated, switched.json().unmatched]).toEqual([[], ["carl", "pat", "vic"]]);
  });

  test("can be run again after going back to Local, correcting an email, without anyone losing their identity", async () => {
    const { e, idp } = await withIdentityProvider();
    const pat = (await e.api.post(e.carl, "/v1/personal-access-tokens", { name: "CI" })).json().token;
    await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc", emails: { carl: "wrong@example.test" } });
    await e.api.put(e.admin, "/v1/install/login-mode", { mode: "local" });
    const again = await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc", emails: { carl: "carl@example.test" } });
    idp.person("sub-carl", { email: "carl@example.test" });
    expect([again.statusCode, again.json().migrated, (await oidcSignIn(e, idp, "sub-carl")).json().memberId, (await e.api.get(pat, "/v1/session")).statusCode]).toEqual([
      200,
      [{ username: "carl", email: "carl@example.test" }],
      e.carlId,
      200,
    ]);
  });

  test("someone already matched stays matched when the migration runs again without their email", async () => {
    const { e } = await withIdentityProvider();
    await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc", emails: { carl: "carl@example.test" } });
    await e.api.put(e.admin, "/v1/install/login-mode", { mode: "local" });
    const again = (await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc" })).json();
    expect([again.migrated, again.unmatched]).toEqual([[{ username: "carl", email: "carl@example.test" }], ["pat", "vic"]]);
  });

  test("the member directory still gives each Local Account's username once Members go by another name", async () => {
    const { e } = await withIdentityProvider();
    await e.api.put(e.admin, "/v1/install/login-mode", { mode: "oidc", emails: { carl: "carl@example.test" } });
    const carl = (await e.api.get(e.admin, "/v1/members")).json().find((m: { id: string }) => m.id === e.carlId);
    expect([carl.name, carl.username]).toEqual(["carl@example.test", "carl"]);
  });

  test("going back to Local Login Mode lets Local Accounts in again and keeps OIDC identities out", async () => {
    const { e, idp } = await oidcInstall();
    idp.person("sub-nina", { email: "nina@example.test" });
    const nina = (await oidcSignIn(e, idp, "sub-nina")).json().token;
    // Managing tokens takes a Session, so Nina makes hers before the switch.
    const ninaToken = (await e.api.post(nina, "/v1/personal-access-tokens", { name: "CI" })).json().token;
    await e.api.put(e.admin, "/v1/install/login-mode", { mode: "local" });
    expect([typeof (await signIn(e.app, "carl")), (await e.api.get(nina, "/v1/session")).statusCode, (await e.api.get(ninaToken, "/v1/session")).statusCode]).toEqual(["string", 401, 401]);
  });
});

describe("A Member disabled in the identity provider", () => {
  test("loses their Session within the hour, and is not offboarded on that signal alone", async () => {
    const { e, idp } = await oidcInstall();
    await e.api.post(e.admin, "/v1/organizations/mri/grants", { email: "nina@example.test", role: "Viewer", delegable: false });
    idp.person("sub-nina", { email: "nina@example.test" });
    const { token, memberId } = (await oidcSignIn(e, idp, "sub-nina")).json();
    idp.person("sub-nina", { disabled: true });
    const atOnce = (await e.api.get(token, "/v1/session")).statusCode;
    e.clock.now = new Date(e.clock.now.getTime() + HOUR + 1000);
    const later = (await e.api.get(token, "/v1/session")).statusCode;
    const grants = (await e.api.get(e.admin, "/v1/members")).json().find((m: { id: string }) => m.id === memberId).grants.length;
    expect([atOnce, later, grants]).toEqual([200, 401, 1]);
  });

  test("pointing the install at a different identity provider signs out everyone who came through the old one", async () => {
    const { e, idp, settings } = await oidcInstall();
    idp.person("sub-nina", { email: "nina@example.test" });
    const nina = (await oidcSignIn(e, idp, "sub-nina")).json().token;
    const other = await identityProvider();
    closing.push(other.close);
    await e.api.put(e.admin, "/v1/install/identity-provider", { ...settings, issuer: other.issuer });
    expect((await e.api.get(nina, "/v1/session")).statusCode).toBe(401);
  });

  test("an identity-provider sign-in never counts towards a Local Account's sign-in record", async () => {
    const { e, idp } = await oidcInstall();
    // A subject that happens to be a Local Account's username, from a provider that gives no email.
    idp.person("admin", {});
    const logged = async () => (await e.db.selectFrom("sign_in_log").select("id").where("username", "=", "admin").execute()).length;
    const before = await logged();
    const signedIn = await oidcSignIn(e, idp, "admin");
    expect([signedIn.statusCode, (await logged()) - before]).toEqual([201, 0]);
  });

  test("a Member still enabled carries on past the hour", async () => {
    const { e, idp } = await oidcInstall();
    idp.person("sub-nina", { email: "nina@example.test" });
    const { token } = (await oidcSignIn(e, idp, "sub-nina")).json();
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      e.clock.now = new Date(e.clock.now.getTime() + HOUR + 1000);
      statuses.push((await e.api.get(token, "/v1/session")).statusCode);
    }
    expect(statuses).toEqual([200, 200, 200]);
  });
});

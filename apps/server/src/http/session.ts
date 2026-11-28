import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { Db } from "../db/connect.ts";
import type { Database } from "../db/schema.ts";
import type { Queryable } from "../db/store.ts";
import { uuidv7 } from "../ids.ts";
import { readInstall } from "../install.ts";
import { beginSignIn, completeSignIn, type Claims } from "../oidc.ts";
import { hashPassword, verifyPassword } from "../passwords.ts";
import { issueOidcSession, issueSession, revokeToken, supersedeCredentials } from "../tokens.ts";
import { memberNames, named } from "../views/members.ts";
import { bearerToken, noContent, problem, signedIn, signedInWithSession, text, type Context } from "./context.ts";

const LOCKOUT_FAILURES = 3;
const LOCKOUT = 30 * 60 * 1000;
const LOCKED = "Too many failed attempts from here; try again later";

/** Signing in and out, and a Member's own password (ADR 0008). */
export const sessionRoutes =
  (context: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, now } = context;

    app.post(
      "/v1/session",
      {
        schema: {
          summary: "Sign in with a Local Account",
          body: z.object({ username: text, password: text }).strict(),
          response: { 201: z.object({ token: z.string(), memberId: z.string() }), 401: problem, 429: problem },
        },
      },
      async (request, reply) => {
        const { username, password } = request.body;
        const at = now();
        const outcome = await attempt(db, username, request.ip, at, async (tx) => {
          const account = await tx
            .selectFrom("local_accounts")
            .selectAll()
            .where(sql<boolean>`lower(username) = lower(${username})`)
            .where("disabled", "=", false)
            .executeTakeFirst();
          if (!(await verifyPassword(password, account?.password_hash))) return undefined;
          // In OIDC Login Mode only System Administrators' Local Accounts work: their way in if the identity provider fails.
          if ((await readInstall(tx)).loginMode === "oidc" && !(await isSystemAdministrator(tx, account!.member_id))) return undefined;
          // Issued under the credential version just checked, so a reset racing this sign-in voids it.
          return { memberId: account!.member_id, token: await issueSession(tx, account!.member_id, at, account!.credential_version) };
        });
        if (outcome === "locked") return reply.code(429).send({ error: LOCKED });
        // The same answer whether the username exists or not.
        if (outcome === undefined) return reply.code(401).send({ error: "That username and password do not match" });
        return reply.code(201).send(outcome);
      },
    );

    app.get(
      "/v1/session",
      {
        schema: {
          summary: "Who is signed in",
          response: {
            200: z.object({
              memberId: z.string(),
              name: z.string(),
              /** Their Local Account's username, if they have one. */
              username: z.string().nullable(),
              systemAdministrator: z.boolean(),
              /** How they sign in: with a Local Account's password, or through the identity provider. */
              loginMethod: z.enum(["local", "oidc"]),
            }),
            401: problem,
          },
        },
      },
      async (request, reply) => {
        const memberId = await signedIn(context, request, reply);
        if (memberId === undefined) return reply;
        const [account, systemAdministrator, install, names] = await Promise.all([
          db.selectFrom("local_accounts").select("username").where("member_id", "=", memberId).executeTakeFirst(),
          isSystemAdministrator(db, memberId),
          readInstall(db),
          memberNames(db, [memberId]),
        ]);
        const local = account !== undefined && (install.loginMode === "local" || systemAdministrator);
        return { ...named(names, memberId), memberId, username: account?.username ?? null, systemAdministrator, loginMethod: local ? "local" : "oidc" } as const;
      },
    );

    app.post(
      "/v1/session/oidc/start",
      {
        schema: {
          summary: "Begin signing in through the identity provider: send the browser to authorizationUrl",
          description: "Keep `state`; the identity provider sends the browser back to the install's redirectUri with `code` and `state`, which must match.",
          response: { 200: z.object({ authorizationUrl: z.string(), state: z.string() }), 409: problem, 503: problem },
        },
      },
      async (_request, reply) => {
        const install = await readInstall(db);
        if (install.loginMode !== "oidc" || install.identityProvider === null) {
          return reply.code(409).send({ error: "This install signs Members in with Local Accounts", refusal: "conflict" });
        }
        try {
          return await beginSignIn(db, install.identityProvider, now());
        } catch {
          return reply.code(503).send({ error: "The identity provider cannot be reached; try again shortly" });
        }
      },
    );

    app.post(
      "/v1/session/oidc",
      {
        schema: {
          summary: "Finish signing in through the identity provider with the code and state it sent back",
          body: z.object({ code: text, state: text }).strict(),
          response: { 201: z.object({ token: z.string(), memberId: z.string() }), 401: problem, 409: problem },
        },
      },
      async (request, reply) => {
        const install = await readInstall(db);
        if (install.loginMode !== "oidc" || install.identityProvider === null) {
          return reply.code(409).send({ error: "This install signs Members in with Local Accounts", refusal: "conflict" });
        }
        const at = now();
        const claims = await completeSignIn(db, install.identityProvider, request.body, at);
        if (claims === undefined) return reply.code(401).send({ error: "That sign-in could not be completed; start again" });
        const outcome = await db.transaction().execute(async (tx) => {
          const memberId = await memberFor(tx, claims, at);
          await tx
            .insertInto("sign_in_log")
            // Marked so it can never be taken for a Local Account's username (which cannot contain a colon),
            // and so never counts towards or against a Local Account's lockout.
            .values({ at, username: `oidc:${claims.email ?? claims.subject}`, address: request.ip, member_id: memberId, succeeded: true })
            .execute();
          return { memberId, token: await issueOidcSession(tx, memberId, at, claims.refreshToken) };
        });
        return reply.code(201).send(outcome);
      },
    );

    app.delete("/v1/session", { schema: { summary: "Sign out", response: { 204: noContent } } }, async (request, reply) => {
      const token = bearerToken(request);
      if (token !== undefined) await revokeToken(db, token);
      return reply.code(204).send(null);
    });

    app.put(
      "/v1/session/password",
      {
        schema: {
          summary: "Change your own password, ending your other Sessions",
          body: z.object({ currentPassword: text, newPassword: text }).strict(),
          response: { 204: noContent, 401: problem, 403: problem, 429: problem },
        },
      },
      async (request, reply) => {
        const memberId = await signedInWithSession(context, request, reply);
        if (memberId === undefined) return reply;
        const { currentPassword, newPassword } = request.body;
        const account = await db.selectFrom("local_accounts").selectAll().where("member_id", "=", memberId).executeTakeFirst();
        if (account === undefined) return reply.code(403).send({ error: "You have no Local Account" });
        const newHash = await hashPassword(newPassword);
        // Guessing the current password with a stolen Session counts towards the same lockout as signing in.
        const outcome = await attempt(db, account.username, request.ip, now(), async (tx) => {
          if (!(await verifyPassword(currentPassword, account.password_hash))) return undefined;
          await tx.updateTable("local_accounts").set({ password_hash: newHash }).where("member_id", "=", memberId).execute();
          await supersedeCredentials(tx, memberId, bearerToken(request));
          return { memberId };
        });
        if (outcome === "locked") return reply.code(429).send({ error: LOCKED });
        if (outcome === undefined) return reply.code(403).send({ error: "Your current password is not right" });
        return reply.code(204).send(null);
      },
    );
  };

const isSystemAdministrator = async (db: Queryable, memberId: string) =>
  (await db.selectFrom("system_administrators").select("member_id").where("member_id", "=", memberId).executeTakeFirst()) !== undefined;

/**
 * The Member someone who signed in through the identity provider is. Known by subject: that Member. Otherwise an
 * email the identity provider vouches for claims the identity waiting for it (a Grant made by email, or a
 * migrated Local Account). Otherwise they are new, and hold nothing until someone makes them a Grant.
 */
async function memberFor(tx: Transaction<Database>, claims: Claims, at: Date): Promise<string> {
  const known = await tx.selectFrom("oidc_identities").select("member_id").where("subject", "=", claims.subject).executeTakeFirst();
  if (known !== undefined) {
    if (claims.name !== undefined) await tx.updateTable("oidc_identities").set({ name: claims.name }).where("member_id", "=", known.member_id).execute();
    return known.member_id;
  }
  const byEmail =
    claims.email === undefined
      ? undefined
      : await tx.selectFrom("oidc_identities").select(["member_id", "subject"]).where(sql<boolean>`lower(email) = lower(${claims.email})`).executeTakeFirst();
  if (byEmail !== undefined && byEmail.subject === null && claims.emailVerified) {
    await tx.updateTable("oidc_identities").set({ subject: claims.subject, name: claims.name ?? null }).where("member_id", "=", byEmail.member_id).execute();
    return byEmail.member_id;
  }
  const memberId = uuidv7(at);
  // Only a verified email is recorded, and one already spoken for stays with whoever holds it. Otherwise
  // someone could sign in once under another person's address and wait for a Grant to be made to it.
  const email = claims.email === undefined || !claims.emailVerified || byEmail !== undefined ? null : claims.email.toLowerCase();
  await tx.insertInto("oidc_identities").values({ member_id: memberId, subject: claims.subject, email, name: claims.name ?? claims.email ?? null }).execute();
  return memberId;
}

/**
 * One attempt at a password for a username from an address: refused if locked out, otherwise `check` runs and
 * its success or failure is logged. Attempts for the same username and address queue behind a Postgres advisory
 * lock, so guesses sent all at once are counted one by one. READ COMMITTED, so each sees the last one's log entry.
 */
async function attempt<T>(
  db: Db,
  username: string,
  address: string,
  at: Date,
  check: (tx: Transaction<Database>) => Promise<T | undefined>,
): Promise<T | undefined | "locked"> {
  return db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`${username.toLowerCase()}|${address}`}))`.execute(tx);
    if (await lockedOut(tx, username, address, at)) return "locked";
    const result = await check(tx);
    const memberId = (result as { memberId?: string } | undefined)?.memberId ?? null;
    await tx.insertInto("sign_in_log").values({ at, username, address, member_id: memberId, succeeded: result !== undefined }).execute();
    return result;
  });
}

/**
 * Whether attempts for this username from this address are locked: every third consecutive failure since the
 * last success locks them for 30 minutes, and failures before a lock ends do not count afterwards.
 */
async function lockedOut(db: Transaction<Database>, username: string, address: string, now: Date): Promise<boolean> {
  // "Since the last success" by log order, not time: attempts can share a timestamp.
  const lastSuccess = await db
    .selectFrom("sign_in_log")
    .select("id")
    .where(sql<boolean>`lower(username) = lower(${username})`)
    .where("address", "=", address)
    .where("succeeded", "=", true)
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  let failures = db
    .selectFrom("sign_in_log")
    .select("at")
    .where(sql<boolean>`lower(username) = lower(${username})`)
    .where("address", "=", address)
    .where("succeeded", "=", false);
  if (lastSuccess !== undefined) failures = failures.where("id", ">", lastSuccess.id);
  let count = 0;
  let lockedUntil = 0;
  for (const { at } of await failures.orderBy("at").orderBy("id").execute()) {
    count++;
    if (count === LOCKOUT_FAILURES) {
      lockedUntil = at.getTime() + LOCKOUT;
      count = 0;
    }
  }
  return now.getTime() < lockedUntil;
}

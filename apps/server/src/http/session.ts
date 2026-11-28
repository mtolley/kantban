import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { Db } from "../db/connect.ts";
import type { Database } from "../db/schema.ts";
import { hashPassword, verifyPassword } from "../passwords.ts";
import { issueSession, revokeToken, supersedeCredentials } from "../tokens.ts";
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
          response: { 200: z.object({ memberId: z.string(), username: z.string().nullable(), systemAdministrator: z.boolean() }), 401: problem },
        },
      },
      async (request, reply) => {
        const memberId = await signedIn(context, request, reply);
        if (memberId === undefined) return reply;
        const [account, administrator] = await Promise.all([
          db.selectFrom("local_accounts").select("username").where("member_id", "=", memberId).executeTakeFirst(),
          db.selectFrom("system_administrators").select("member_id").where("member_id", "=", memberId).executeTakeFirst(),
        ]);
        return { memberId, username: account?.username ?? null, systemAdministrator: administrator !== undefined };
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

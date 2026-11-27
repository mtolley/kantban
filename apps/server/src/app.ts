import type { Command, RefusalKind, Role } from "@kantban/domain";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { sql } from "kysely";
import { runCommand, type Alongside } from "./commands/run-command.ts";
import type { Db } from "./db/connect.ts";
import { uuidv7 } from "./ids.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";
import type { Transaction } from "kysely";
import type { Database } from "./db/schema.ts";
import { authenticate, issueSession, revokeToken, supersedeCredentials } from "./tokens.ts";

/** How each kind of domain refusal is answered over HTTP. */
const STATUS: Record<RefusalKind, number> = { forbidden: 403, notFound: 404, conflict: 409, invalid: 422 };

const LOCKOUT_FAILURES = 3;
const LOCKOUT = 30 * 60 * 1000;

/** The HTTP application. Everything it needs is passed in, so tests and the real server build it the same way. */
export function buildApp({
  db,
  now = () => new Date(),
  trustedProxies = [],
}: {
  db: Db;
  now?: () => Date;
  /** Proxies whose X-Forwarded-For is believed, so lockout sees each client's real address. */
  trustedProxies?: string[];
}): FastifyInstance {
  const app = Fastify({
    trustProxy: trustedProxies.length > 0 ? trustedProxies : false,
    // A number where text belongs is a bad request, not something to quietly convert.
    ajv: { customOptions: { coerceTypes: false } },
  });

  app.get("/health", async (_request, reply) => {
    try {
      await sql`SELECT 1`.execute(db);
      return { status: "ok", database: "ok" };
    } catch {
      return reply.code(503).send({ status: "unavailable", database: "unreachable" });
    }
  });

  /** The signed-in Member, or a 401 already sent. */
  const memberOf = async (request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> => {
    const token = bearerToken(request);
    const memberId = token === undefined ? undefined : await authenticate(db, token, now());
    if (memberId === undefined) void reply.code(401).send({ error: "Sign in first" });
    return memberId;
  };

  /** Runs a domain command for the signed-in Member and answers with 403 if the domain refuses it. */
  const command = async (
    reply: FastifyReply,
    actor: string,
    c: Command,
    alongside?: Alongside,
  ): Promise<boolean> => {
    const result = await runCommand(db, actor, c, { at: now(), ...(alongside === undefined ? {} : { alongside }) });
    if (!result.ok) void reply.code(STATUS[result.refusal]).send({ error: result.reason, refusal: result.refusal });
    return result.ok;
  };

  app.post<{ Body: { username: string; password: string } }>(
    "/v1/session",
    { schema: { body: object({ username: text, password: text }) } },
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
      if (outcome === "locked") return reply.code(429).send({ error: "Too many failed attempts from here; try again later" });
      // The same answer whether the username exists or not.
      if (outcome === undefined) return reply.code(401).send({ error: "That username and password do not match" });
      return reply.code(201).send(outcome);
    },
  );

  app.get("/v1/session", async (request, reply) => {
    const memberId = await memberOf(request, reply);
    if (memberId === undefined) return reply;
    const [account, administrator] = await Promise.all([
      db.selectFrom("local_accounts").select("username").where("member_id", "=", memberId).executeTakeFirst(),
      db.selectFrom("system_administrators").select("member_id").where("member_id", "=", memberId).executeTakeFirst(),
    ]);
    return { memberId, username: account?.username ?? null, systemAdministrator: administrator !== undefined };
  });

  app.delete("/v1/session", async (request, reply) => {
    const token = bearerToken(request);
    if (token !== undefined) await revokeToken(db, token);
    return reply.code(204).send();
  });

  app.put<{ Body: { currentPassword: string; newPassword: string } }>(
    "/v1/session/password",
    { schema: { body: object({ currentPassword: text, newPassword: text }) } },
    async (request, reply) => {
      const memberId = await memberOf(request, reply);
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
      if (outcome === "locked") return reply.code(429).send({ error: "Too many failed attempts from here; try again later" });
      if (outcome === undefined) return reply.code(403).send({ error: "Your current password is not right" });
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { organizationId: string }; Body: { username: string; password: string; role: Role; delegable: boolean } }>(
    "/v1/organizations/:organizationId/local-accounts",
    {
      schema: {
        body: object({
          username: text,
          password: text,
          role: { type: "string", enum: ["Viewer", "Contributor", "Board Manager", "Organization Administrator"] },
          delegable: { type: "boolean" },
        }),
      },
    },
    async (request, reply) => {
      const actor = await memberOf(request, reply);
      if (actor === undefined) return reply;
      const { username, password, role, delegable } = request.body;
      const memberId = uuidv7(now());
      const hash = await hashPassword(password);
      const created = await command(
        reply,
        actor,
        {
          kind: "createLocalAccount",
          memberId,
          username,
          grantId: uuidv7(now()),
          organizationId: request.params.organizationId,
          role,
          delegable,
        },
        async (tx) => {
          await tx.updateTable("local_accounts").set({ password_hash: hash }).where("member_id", "=", memberId).execute();
        },
      );
      return created ? reply.code(201).send({ memberId }) : reply;
    },
  );

  app.post<{ Params: { memberId: string }; Body: { password: string } }>(
    "/v1/members/:memberId/password-reset",
    { schema: { body: object({ password: text }) } },
    async (request, reply) => {
      const actor = await memberOf(request, reply);
      if (actor === undefined) return reply;
      const { memberId } = request.params;
      const hash = await hashPassword(request.body.password);
      const reset = await command(reply, actor, { kind: "resetLocalAccount", memberId }, async (tx) => {
        await tx.updateTable("local_accounts").set({ password_hash: hash }).where("member_id", "=", memberId).execute();
        // Whoever held the old password must not keep a way in.
        await supersedeCredentials(tx, memberId);
      });
      return reset ? reply.code(204).send() : reply;
    },
  );

  app.post<{ Params: { memberId: string } }>("/v1/members/:memberId/disable", async (request, reply) => {
    const actor = await memberOf(request, reply);
    if (actor === undefined) return reply;
    const { memberId } = request.params;
    const disabled = await command(reply, actor, { kind: "disableLocalAccount", memberId }, async (tx) => {
      await supersedeCredentials(tx, memberId);
    });
    return disabled ? reply.code(204).send() : reply;
  });

  return app;
}

function bearerToken(request: FastifyRequest): string | undefined {
  const match = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "");
  return match?.[1];
}

const text = { type: "string", minLength: 1 } as const;
const object = (properties: Record<string, object>) =>
  ({ type: "object", required: Object.keys(properties), properties, additionalProperties: false }) as const;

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

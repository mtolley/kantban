import { SYSTEM, type Command, type Role } from "@kantban/domain";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { sql } from "kysely";
import { runCommand, type Alongside } from "./commands/run-command.ts";
import type { Db } from "./db/connect.ts";
import { uuidv7 } from "./ids.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";
import { authenticate, issueSession, revokeAllTokens, revokeToken } from "./tokens.ts";

const LOCKOUT_FAILURES = 3;
const LOCKOUT = 30 * 60 * 1000;

/** The HTTP application. Everything it needs is passed in, so tests and the real server build it the same way. */
export function buildApp({ db, now = () => new Date() }: { db: Db; now?: () => Date }): FastifyInstance {
  const app = Fastify();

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
    if (!result.ok) void reply.code(403).send({ error: result.reason });
    return result.ok;
  };

  app.post<{ Body: { username?: string; password?: string } }>("/v1/session", async (request, reply) => {
    const username = request.body?.username ?? "";
    const password = request.body?.password ?? "";
    const at = now();
    if (await lockedOut(db, username, request.ip, at)) {
      return reply.code(429).send({ error: "Too many failed sign-ins from here; try again later" });
    }
    const account = await db
      .selectFrom("local_accounts")
      .selectAll()
      .where(sql<boolean>`lower(username) = lower(${username})`)
      .where("disabled", "=", false)
      .executeTakeFirst();
    const succeeded = await verifyPassword(password, account?.password_hash);
    await db
      .insertInto("sign_in_log")
      .values({ at, username, address: request.ip, member_id: succeeded ? account!.member_id : null, succeeded })
      .execute();
    // The same answer whether the username exists or not.
    if (!succeeded) return reply.code(401).send({ error: "That username and password do not match" });
    return reply.code(201).send({ token: await issueSession(db, account!.member_id, at), memberId: account!.member_id });
  });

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

  app.put<{ Body: { currentPassword?: string; newPassword?: string } }>("/v1/session/password", async (request, reply) => {
    const memberId = await memberOf(request, reply);
    if (memberId === undefined) return reply;
    const { currentPassword = "", newPassword = "" } = request.body ?? {};
    if (newPassword === "") return reply.code(400).send({ error: "A password cannot be empty" });
    const account = await db.selectFrom("local_accounts").selectAll().where("member_id", "=", memberId).executeTakeFirst();
    if (!(await verifyPassword(currentPassword, account?.password_hash))) {
      return reply.code(403).send({ error: "Your current password is not right" });
    }
    await db.updateTable("local_accounts").set({ password_hash: await hashPassword(newPassword) }).where("member_id", "=", memberId).execute();
    return reply.code(204).send();
  });

  app.post<{ Params: { organizationId: string }; Body: { username?: string; password?: string; role?: Role; delegable?: boolean } }>(
    "/v1/organizations/:organizationId/local-accounts",
    async (request, reply) => {
      const actor = await memberOf(request, reply);
      if (actor === undefined) return reply;
      const { username = "", password = "", role = "Viewer", delegable = false } = request.body ?? {};
      if (password === "") return reply.code(400).send({ error: "A password cannot be empty" });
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

  app.post<{ Params: { memberId: string }; Body: { password?: string } }>("/v1/members/:memberId/password-reset", async (request, reply) => {
    const actor = await memberOf(request, reply);
    if (actor === undefined) return reply;
    const password = request.body?.password ?? "";
    if (password === "") return reply.code(400).send({ error: "A password cannot be empty" });
    const { memberId } = request.params;
    const hash = await hashPassword(password);
    const reset = await command(reply, actor, { kind: "resetLocalAccount", memberId }, async (tx) => {
      await tx.updateTable("local_accounts").set({ password_hash: hash }).where("member_id", "=", memberId).execute();
      // Whoever held the old password must not keep a way in.
      await revokeAllTokens(tx, memberId);
    });
    return reset ? reply.code(204).send() : reply;
  });

  app.post<{ Params: { memberId: string } }>("/v1/members/:memberId/disable", async (request, reply) => {
    const actor = await memberOf(request, reply);
    if (actor === undefined) return reply;
    const { memberId } = request.params;
    if (memberId === SYSTEM) return reply.code(403).send({ error: "kantban itself cannot be disabled" });
    const disabled = await command(reply, actor, { kind: "offboardMember", memberId, trigger: "Local Account disabled" }, async (tx) => {
      await tx.updateTable("local_accounts").set({ disabled: true }).where("member_id", "=", memberId).execute();
      await revokeAllTokens(tx, memberId);
    });
    return disabled ? reply.code(204).send() : reply;
  });

  return app;
}

function bearerToken(request: FastifyRequest): string | undefined {
  const match = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "");
  return match?.[1];
}

/**
 * Whether sign-ins for this username from this address are locked: every third consecutive failure since the
 * last success locks them for 30 minutes, and failures before a lock ends do not count afterwards.
 */
async function lockedOut(db: Db, username: string, address: string, now: Date): Promise<boolean> {
  const lastSuccess = await db
    .selectFrom("sign_in_log")
    .select("at")
    .where(sql<boolean>`lower(username) = lower(${username})`)
    .where("address", "=", address)
    .where("succeeded", "=", true)
    .orderBy("at", "desc")
    .limit(1)
    .executeTakeFirst();
  let failures = db
    .selectFrom("sign_in_log")
    .select("at")
    .where(sql<boolean>`lower(username) = lower(${username})`)
    .where("address", "=", address)
    .where("succeeded", "=", false);
  if (lastSuccess !== undefined) failures = failures.where("at", ">", lastSuccess.at);
  let count = 0;
  let lockedUntil = 0;
  for (const { at } of await failures.orderBy("at").execute()) {
    count++;
    if (count === LOCKOUT_FAILURES) {
      lockedUntil = at.getTime() + LOCKOUT;
      count = 0;
    }
  }
  return now.getTime() < lockedUntil;
}

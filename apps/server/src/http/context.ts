import type { Command, RefusalKind } from "@kantban/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { runCommand, type Alongside, type CommandResult } from "../commands/run-command.ts";
import type { Db } from "../db/connect.ts";
import { identify, stillConfirmed } from "../tokens.ts";

/** What every route needs: the database and the clock. */
export type Context = { db: Db; now: () => Date; evaluation?: boolean };

/** How each kind of domain refusal is answered over HTTP. */
const STATUS: Record<RefusalKind, number> = { forbidden: 403, notFound: 404, conflict: 409, invalid: 422 };

/** Non-empty text. */
export const text = z.string().min(1);
export const problem = z.object({ error: z.string(), refusal: z.string().optional() });
/** A 204 answer: nothing to say. */
export const noContent = z.null();

export function bearerToken(request: FastifyRequest): string | undefined {
  return /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];
}

/** Whose request this is, if its bearer token is current (and, for an OIDC Session, still confirmed). */
async function identityOf({ db, now }: Context, request: FastifyRequest) {
  const token = bearerToken(request);
  const identity = token === undefined ? undefined : await identify(db, token, now());
  if (identity === undefined || token === undefined) return undefined;
  return identity.kind !== "session" || (await stillConfirmed(db, token, now())) ? identity : undefined;
}

/** The signed-in Member, or undefined with a 401 already sent. */
export async function signedIn(context: Context, request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> {
  const identity = await identityOf(context, request);
  if (identity === undefined) void reply.code(401).send({ error: "Sign in first" });
  return identity?.memberId;
}

/**
 * As `signedIn`, but only for a Session: a Personal Access Token is answered with 403. For what an integration
 * must never do on a Member's behalf, such as managing tokens or changing a password.
 */
export async function signedInWithSession(context: Context, request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> {
  const identity = await identityOf(context, request);
  if (identity === undefined) void reply.code(401).send({ error: "Sign in first" });
  else if (identity.kind !== "session") void reply.code(403).send({ error: "A Personal Access Token cannot do this; sign in instead", refusal: "forbidden" });
  return identity?.kind === "session" ? identity.memberId : undefined;
}

/** The signed-in System Administrator, or undefined with a 401 or 403 already sent. */
export async function signedInAsSystemAdministrator(context: Context, request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> {
  const memberId = await signedInWithSession(context, request, reply);
  if (memberId === undefined) return undefined;
  const found = await context.db.selectFrom("system_administrators").select("member_id").where("member_id", "=", memberId).executeTakeFirst();
  if (found === undefined) void reply.code(403).send({ error: "Only a System Administrator can do this", refusal: "forbidden" });
  return found?.member_id;
}

/**
 * Runs one domain command for the signed-in Member. A refusal is answered at once with its HTTP status;
 * the result is returned either way. An `Idempotency-Key` header makes retries safe.
 */
export async function perform(
  { db, now }: Context,
  request: FastifyRequest,
  reply: FastifyReply,
  actor: string,
  command: Command,
  alongside?: Alongside,
): Promise<CommandResult> {
  const idempotencyKey = request.headers["idempotency-key"];
  const result = await runCommand(db, actor, command, {
    at: now(),
    ...(typeof idempotencyKey === "string" ? { idempotencyKey } : {}),
    ...(alongside === undefined ? {} : { alongside }),
  });
  if (!result.ok) void reply.code(STATUS[result.refusal]).send({ error: result.reason, refusal: result.refusal });
  return result;
}

import type { Command, RefusalKind } from "@kantban/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { runCommand, type Alongside, type CommandResult } from "../commands/run-command.ts";
import type { Db } from "../db/connect.ts";
import { authenticate } from "../tokens.ts";

/** What every route needs: the database and the clock. */
export type Context = { db: Db; now: () => Date };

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

/** The signed-in Member, or undefined with a 401 already sent. */
export async function signedIn({ db, now }: Context, request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> {
  const token = bearerToken(request);
  const memberId = token === undefined ? undefined : await authenticate(db, token, now());
  if (memberId === undefined) void reply.code(401).send({ error: "Sign in first" });
  return memberId;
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

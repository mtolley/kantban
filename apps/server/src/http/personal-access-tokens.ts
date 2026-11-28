import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { appendHistory, type Queryable } from "../db/store.ts";
import { uuidv7 } from "../ids.ts";
import { issuePersonalAccessToken, PERSONAL_ACCESS_TOKEN_DAYS } from "../tokens.ts";
import { noContent, problem, signedInWithSession, text, type Context } from "./context.ts";

const DAY = 24 * 60 * 60 * 1000;
const listed = z.object({ id: z.string(), name: z.string(), createdAt: z.string(), lastUsedAt: z.string(), expiresAt: z.string() });

/**
 * Personal Access Tokens: an integration acts as the Member who created one. Managing them takes a Session,
 * so a leaked token cannot mint or revoke others.
 */
export const personalAccessTokenRoutes =
  (context: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, now } = context;
    // Asked on whichever connection the caller is using: inside a transaction, that transaction.
    const isSystemAdministrator = async (memberId: string, on: Queryable = db) =>
      (await on.selectFrom("system_administrators").select("member_id").where("member_id", "=", memberId).executeTakeFirst()) !== undefined;

    app.post(
      "/v1/personal-access-tokens",
      {
        schema: {
          summary: "Create a Personal Access Token; the token itself is shown only in this answer",
          body: z
            .object({
              name: text,
              expiresInDays: z.number().int().min(1).max(PERSONAL_ACCESS_TOKEN_DAYS.longest).default(PERSONAL_ACCESS_TOKEN_DAYS.default),
            })
            .strict(),
          response: { 201: z.object({ id: z.string(), token: z.string(), name: z.string(), expiresAt: z.string() }), 401: problem, 403: problem },
        },
      },
      async (request, reply) => {
        const memberId = await signedInWithSession(context, request, reply);
        if (memberId === undefined) return reply;
        const at = now();
        const { name, expiresInDays } = request.body;
        const [id, expiresAt] = [uuidv7(at), new Date(at.getTime() + expiresInDays * DAY)];
        const token = await db.transaction().execute(async (tx) => {
          await appendHistory(tx, [{ at, actor: memberId, kind: "personalAccessTokenCreated", memberId, tokenId: id, name, expiresAt: expiresAt.toISOString() }]);
          return issuePersonalAccessToken(tx, { id, memberId, name, expiresAt }, at);
        });
        return reply.code(201).send({ id, token, name, expiresAt: expiresAt.toISOString() });
      },
    );

    app.get(
      "/v1/personal-access-tokens",
      {
        schema: {
          summary: "Your Personal Access Tokens, or (for a System Administrator) another Member's; never the tokens themselves",
          querystring: z.object({ memberId: z.string().optional() }),
          response: { 200: z.array(listed), 401: problem, 403: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedInWithSession(context, request, reply);
        if (actor === undefined) return reply;
        const memberId = request.query.memberId ?? actor;
        if (memberId !== actor && !(await isSystemAdministrator(actor))) {
          return reply.code(403).send({ error: "Only a System Administrator can see another Member's Personal Access Tokens", refusal: "forbidden" });
        }
        const tokens = await db
          .selectFrom("tokens")
          .select(["id", "name", "created_at", "last_used_at", "expires_at"])
          .where("member_id", "=", memberId)
          .where("kind", "=", "personalAccessToken")
          .where("expires_at", ">", now())
          .orderBy("created_at")
          .orderBy("id")
          .execute();
        return tokens.map((t) => ({
          id: t.id!,
          name: t.name ?? "",
          createdAt: t.created_at.toISOString(),
          lastUsedAt: t.last_used_at.toISOString(),
          expiresAt: t.expires_at.toISOString(),
        }));
      },
    );

    app.delete(
      "/v1/personal-access-tokens/:tokenId",
      {
        schema: {
          summary: "Revoke a Personal Access Token: your own, or anyone's if you are a System Administrator",
          params: z.object({ tokenId: z.string() }),
          response: { 204: noContent, 401: problem, 403: problem, 404: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedInWithSession(context, request, reply);
        if (actor === undefined) return reply;
        const at = now();
        const revoked = await db.transaction().execute(async (tx) => {
          const token = await tx.selectFrom("tokens").select(["member_id"]).where("id", "=", request.params.tokenId).executeTakeFirst();
          // Someone else's token does not exist for anyone but a System Administrator.
          if (token === undefined || (token.member_id !== actor && !(await isSystemAdministrator(actor, tx)))) return false;
          await tx.deleteFrom("tokens").where("id", "=", request.params.tokenId).execute();
          await appendHistory(tx, [{ at, actor, kind: "personalAccessTokenRevoked", memberId: token.member_id, tokenId: request.params.tokenId }]);
          return true;
        });
        return revoked ? reply.code(204).send(null) : reply.code(404).send({ error: "No such Personal Access Token" });
      },
    );
  };

import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { uuidv7 } from "../ids.ts";
import { hashPassword } from "../passwords.ts";
import { supersedeCredentials } from "../tokens.ts";
import { noContent, perform, problem, signedIn, text, type Context } from "./context.ts";

const ROLES = ["Viewer", "Contributor", "Board Manager", "Organization Administrator"] as const;

/** Creating, resetting and disabling Local Accounts (ADR 0005). Passwords never reach the domain. */
export const accountRoutes =
  (context: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const { now } = context;

    app.post(
      "/v1/organizations/:organizationId/local-accounts",
      {
        schema: {
          summary: "Create a Local Account together with its first Grant",
          params: z.object({ organizationId: z.string() }),
          body: z.object({ username: text, password: text, role: z.enum(ROLES), delegable: z.boolean() }).strict(),
          response: { 201: z.object({ memberId: z.string() }), 401: problem, 403: problem, 404: problem, 409: problem, 422: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { username, password, role, delegable } = request.body;
        const memberId = uuidv7(now());
        const hash = await hashPassword(password);
        const result = await perform(
          context,
          request,
          reply,
          actor,
          { kind: "createLocalAccount", memberId, username, grantId: uuidv7(now()), organizationId: request.params.organizationId, role, delegable },
          async (tx) => {
            await tx.updateTable("local_accounts").set({ password_hash: hash }).where("member_id", "=", memberId).execute();
          },
        );
        return result.ok ? reply.code(201).send({ memberId }) : reply;
      },
    );

    app.post(
      "/v1/members/:memberId/password-reset",
      {
        schema: {
          summary: "Reset a Member's Local Account password, ending their Sessions",
          params: z.object({ memberId: z.string() }),
          body: z.object({ password: text }).strict(),
          response: { 204: noContent, 401: problem, 403: problem, 404: problem, 422: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { memberId } = request.params;
        const hash = await hashPassword(request.body.password);
        const result = await perform(context, request, reply, actor, { kind: "resetLocalAccount", memberId }, async (tx) => {
          await tx.updateTable("local_accounts").set({ password_hash: hash }).where("member_id", "=", memberId).execute();
          // Whoever held the old password must not keep a way in.
          await supersedeCredentials(tx, memberId);
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/members/:memberId/disable",
      {
        schema: {
          summary: "Disable a Local Account, offboarding its Member",
          params: z.object({ memberId: z.string() }),
          response: { 204: noContent, 401: problem, 403: problem, 404: problem, 409: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { memberId } = request.params;
        const result = await perform(context, request, reply, actor, { kind: "disableLocalAccount", memberId }, async (tx) => {
          await supersedeCredentials(tx, memberId);
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );
  };

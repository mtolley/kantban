import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { uuidv7 } from "../ids.ts";
import { readInstall } from "../install.ts";
import { hashPassword } from "../passwords.ts";
import { revokeAllTokens, supersedeCredentials } from "../tokens.ts";
import { loadDirectory } from "../views/members.ts";
import { noContent, perform, problem, signedIn, signedInWithSession, text, type Context } from "./context.ts";

const ROLES = ["Viewer", "Contributor", "Board Manager", "Organization Administrator"] as const;

/** The member directory, offboarding, and creating, resetting and disabling Local Accounts (ADR 0005). Passwords never reach the domain. */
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
        if ((await readInstall(context.db)).loginMode === "oidc") {
          return reply.code(409).send({ error: "In OIDC Login Mode, Members sign in through the identity provider", refusal: "conflict" });
        }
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
        // A password is a way in: a leaked Personal Access Token must not be able to turn itself into one.
        const actor = await signedInWithSession(context, request, reply);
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

    app.get(
      "/v1/members",
      {
        schema: {
          summary: "The Members holding Grants on Organizations you can see, with those Grants",
          response: {
            200: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                systemAdministrator: z.boolean(),
                disabled: z.boolean().nullable(),
                username: z.string().nullable(),
                grants: z.array(z.object({ id: z.string(), organizationId: z.string(), role: z.string(), delegable: z.boolean() })),
              }),
            ),
            401: problem,
          },
        },
      },
      async (request, reply) => {
        const member = await signedIn(context, request, reply);
        return member === undefined ? reply : loadDirectory(context.db, member);
      },
    );

    app.post(
      "/v1/members/:memberId/offboard",
      {
        schema: {
          summary: "Offboard a Member: revoke their Grants, remove them as Owner of unfinished Work Items and end their Sessions",
          params: z.object({ memberId: z.string() }),
          body: z.object({ reason: text.optional() }).strict(),
          response: { 204: noContent, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { memberId } = request.params;
        const trigger = request.body.reason ?? "Offboarded by a System Administrator";
        const result = await perform(context, request, reply, actor, { kind: "offboardMember", memberId, trigger }, async (tx) => {
          await revokeAllTokens(tx, memberId);
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );
  };

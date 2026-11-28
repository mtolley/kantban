import type { HistoryEntry } from "@kantban/domain";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import { readInstall } from "../install.ts";
import { uuidv7 } from "../ids.ts";
import { loadOrganizationTree } from "../views/organizations.ts";
import { noContent, perform, problem, signedIn, text, type Context } from "./context.ts";

const ROLES = ["Viewer", "Contributor", "Board Manager", "Organization Administrator"] as const;
const state = z.enum(["Not Started", "In Progress", "Done"]);
const created = z.object({ id: z.string() });
const refusals = { 401: problem, 403: problem, 404: problem, 409: problem, 422: problem };
const done = { 204: noContent, ...refusals };
const params = {
  organizationId: z.object({ organizationId: z.string() }),
  grantId: z.object({ grantId: z.string() }),
  levelId: z.object({ levelId: z.string() }),
  boardId: z.object({ boardId: z.string() }),
  columnId: z.object({ columnId: z.string() }),
};
const wipLimit = z.object({ limit: z.number().int().min(0).nullable() }).strict();

/** The first History entry of a kind: where a created thing's identity is read, so idempotent retries agree. */
const first = <K extends HistoryEntry["kind"]>(history: HistoryEntry[], kind: K) =>
  history.find((h): h is Extract<HistoryEntry, { kind: K }> => h.kind === kind)!;

/** Organizations, Grants, Level Schemes, Boards and Columns: one endpoint per domain command. */
export const adminRoutes =
  (context: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, now } = context;

    app.get(
      "/v1/organizations",
      {
        schema: {
          summary: "The Organizations you can see, top down, with their Levels, Boards and your Grants",
          response: {
            200: z.array(
              z.object({
                id: z.string(),
                parentId: z.string().nullable(),
                name: z.string(),
                levels: z.array(z.object({ id: z.string(), name: z.string() })),
                definesLevelScheme: z.boolean(),
                boards: z.array(z.object({ id: z.string(), name: z.string(), levelId: z.string() })),
                myGrants: z.array(z.object({ id: z.string(), role: z.string(), delegable: z.boolean() })),
              }),
            ),
            401: problem,
          },
        },
      },
      async (request, reply) => {
        const member = await signedIn(context, request, reply);
        return member === undefined ? reply : loadOrganizationTree(db, member);
      },
    );

    app.post(
      "/v1/organizations/:organizationId/organizations",
      { schema: { summary: "Create a sub-Organization", params: params.organizationId, body: z.object({ name: text }).strict(), response: { 201: created, ...refusals } } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "createOrganization",
          organizationId: uuidv7(now()),
          parentId: request.params.organizationId,
          name: request.body.name,
        });
        return result.ok ? reply.code(201).send({ id: first(result.history, "organizationCreated").organizationId }) : reply;
      },
    );

    app.patch(
      "/v1/organizations/:organizationId",
      { schema: { summary: "Rename an Organization", params: params.organizationId, body: z.object({ name: text }).strict(), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "renameOrganization", organizationId: request.params.organizationId, name: request.body.name });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/organizations/:organizationId/move",
      { schema: { summary: "Move an Organization to a new parent", params: params.organizationId, body: z.object({ newParentId: z.string() }).strict(), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "moveOrganization",
          organizationId: request.params.organizationId,
          newParentId: request.body.newParentId,
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/organizations/:organizationId/grants",
      {
        schema: {
          summary: "Grant a Member a Role on an Organization and everything below it",
          description: "Name the Member by memberId or, in OIDC Login Mode, by the email they sign in with: someone who has never signed in gets the Grant when they first do.",
          params: params.organizationId,
          body: z.object({ memberId: z.string().optional(), email: z.email().optional(), role: z.enum(ROLES), delegable: z.boolean() }).strict(),
          response: { 201: created, ...refusals },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { email, role, delegable } = request.body;
        if ((request.body.memberId === undefined) === (email === undefined)) {
          return reply.code(422).send({ error: "Name the Member by memberId or by email, not both", refusal: "invalid" });
        }
        if (email !== undefined && (await readInstall(db)).loginMode !== "oidc") {
          return reply.code(409).send({ error: "Granting by email needs OIDC Login Mode; create a Local Account instead", refusal: "conflict" });
        }
        const known = email === undefined ? undefined : await db.selectFrom("oidc_identities").select("member_id").where(sql<boolean>`lower(email) = lower(${email})`).executeTakeFirst();
        const memberId = request.body.memberId ?? known?.member_id ?? uuidv7(now());
        const result = await perform(
          context,
          request,
          reply,
          actor,
          { kind: "grant", grantId: uuidv7(now()), memberId, organizationId: request.params.organizationId, role, delegable },
          // Someone not yet known is recorded by email in the same transaction; their first sign-in claims it.
          email === undefined || known !== undefined
            ? undefined
            : async (tx) => {
                await tx.insertInto("oidc_identities").values({ member_id: memberId, subject: null, email: email.toLowerCase(), name: null }).execute();
              },
        );
        return result.ok ? reply.code(201).send({ id: first(result.history, "grantMade").grantId }) : reply;
      },
    );

    app.delete(
      "/v1/grants/:grantId",
      { schema: { summary: "Revoke a Grant (Grants its holder made are kept)", params: params.grantId, response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "revoke", grantId: request.params.grantId });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.put(
      "/v1/organizations/:organizationId/level-scheme",
      {
        schema: {
          summary: "Define the Level Scheme for an Organization and everything below it, Levels top first",
          params: params.organizationId,
          body: z.object({ levels: z.array(text).min(1) }).strict(),
          response: { 201: z.object({ id: z.string(), levels: z.array(z.object({ id: z.string(), name: z.string() })) }), ...refusals },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "defineLevelScheme",
          levelSchemeId: uuidv7(now()),
          organizationId: request.params.organizationId,
          levels: request.body.levels.map((name) => ({ id: uuidv7(now()), name })),
        });
        if (!result.ok) return reply;
        const defined = first(result.history, "levelSchemeDefined");
        return reply.code(201).send({ id: defined.levelSchemeId, levels: defined.levels });
      },
    );

    app.patch(
      "/v1/levels/:levelId",
      { schema: { summary: "Rename a Level", params: params.levelId, body: z.object({ name: text }).strict(), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "renameLevel", levelId: request.params.levelId, name: request.body.name });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/organizations/:organizationId/levels",
      {
        schema: {
          summary: "Add a Level at the top or bottom of the Level Scheme this Organization defines",
          params: params.organizationId,
          body: z.object({ name: text, position: z.enum(["top", "bottom"]) }).strict(),
          response: { 201: created, ...refusals },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const scheme = await db.selectFrom("level_schemes").select("id").where("organization_id", "=", request.params.organizationId).executeTakeFirst();
        if (scheme === undefined) return reply.code(404).send({ error: "This Organization defines no Level Scheme", refusal: "notFound" });
        const result = await perform(context, request, reply, actor, {
          kind: "addLevel",
          levelSchemeId: scheme.id,
          level: { id: uuidv7(now()), name: request.body.name },
          position: request.body.position,
        });
        return result.ok ? reply.code(201).send({ id: first(result.history, "levelAdded").level.id }) : reply;
      },
    );

    app.post(
      "/v1/organizations/:organizationId/boards",
      {
        schema: {
          summary: "Create a Board at one Level, with at least one Column for each State",
          params: params.organizationId,
          body: z.object({ name: text, levelId: z.string(), columns: z.array(z.object({ name: text, state }).strict()).min(1) }).strict(),
          response: { 201: z.object({ id: z.string(), columnIds: z.array(z.string()) }), ...refusals },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { name, levelId, columns } = request.body;
        const result = await perform(context, request, reply, actor, {
          kind: "createBoard",
          boardId: uuidv7(now()),
          name,
          organizationId: request.params.organizationId,
          levelId,
          columns: columns.map((c) => ({ id: uuidv7(now()), name: c.name, state: c.state })),
        });
        if (!result.ok) return reply;
        const board = first(result.history, "boardCreated");
        return reply.code(201).send({ id: board.boardId, columnIds: board.columns.map((c) => c.id) });
      },
    );

    app.post(
      "/v1/boards/:boardId/columns",
      {
        schema: {
          summary: "Add a Column at a position (0 is first)",
          params: params.boardId,
          body: z.object({ name: text, state, position: z.number().int().min(0) }).strict(),
          response: { 201: created, ...refusals },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { name, position } = request.body;
        const result = await perform(context, request, reply, actor, {
          kind: "addColumn",
          boardId: request.params.boardId,
          column: { id: uuidv7(now()), name, state: request.body.state },
          position,
        });
        return result.ok ? reply.code(201).send({ id: first(result.history, "columnAdded").column.id }) : reply;
      },
    );

    app.patch(
      "/v1/columns/:columnId",
      { schema: { summary: "Rename a Column", params: params.columnId, body: z.object({ name: text }).strict(), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "renameColumn", columnId: request.params.columnId, name: request.body.name });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/columns/:columnId/remap",
      { schema: { summary: "Change an empty Column's State", params: params.columnId, body: z.object({ state }).strict(), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "remapColumn", columnId: request.params.columnId, state: request.body.state });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.delete(
      "/v1/columns/:columnId",
      {
        schema: {
          summary: "Remove a Column, moving its Work Items to another Column of the same State",
          params: params.columnId,
          querystring: z.object({ destinationColumnId: z.string() }),
          response: done,
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "removeColumn",
          columnId: request.params.columnId,
          destinationColumnId: request.query.destinationColumnId,
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.put(
      "/v1/boards/:boardId/column-order",
      {
        schema: { summary: "Reorder a Board's Columns, naming each exactly once", params: params.boardId, body: z.object({ columnIds: z.array(z.string()) }).strict(), response: done },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "reorderColumns", boardId: request.params.boardId, columnIds: request.body.columnIds });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.put(
      "/v1/boards/:boardId/wip-limit",
      { schema: { summary: "Set or remove (null) a Board's WIP Limit on Work Items In Progress", params: params.boardId, body: wipLimit, response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "setWipLimit", boardId: request.params.boardId, limit: request.body.limit });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.put(
      "/v1/columns/:columnId/wip-limit",
      { schema: { summary: "Set or remove (null) a Column's WIP Limit", params: params.columnId, body: wipLimit, response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const column = await db.selectFrom("columns").select("board_id").where("id", "=", request.params.columnId).executeTakeFirst();
        if (column === undefined) return reply.code(404).send({ error: "No such Column", refusal: "notFound" });
        const result = await perform(context, request, reply, actor, {
          kind: "setWipLimit",
          boardId: column.board_id,
          columnId: request.params.columnId,
          limit: request.body.limit,
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );
  };

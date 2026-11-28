import type { HistoryEntry } from "@kantban/domain";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { uuidv7 } from "../ids.ts";
import { loadBoardView } from "../views/board.ts";
import { noContent, perform, problem, signedIn, text, type Context } from "./context.ts";

const state = z.enum(["Not Started", "In Progress", "Done"]);
const card = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  state,
  owners: z.array(z.object({ id: z.string(), name: z.string() })),
  ageMs: z.number().nullable(),
  reopens: z.number(),
  openDependencies: z.number(),
  neededBy: z.number(),
  parent: z.object({ id: z.string(), title: z.string(), state }).nullable(),
});
const boardView = z.object({
  id: z.string(),
  name: z.string(),
  organizationId: z.string(),
  organizationName: z.string(),
  levelId: z.string(),
  levelName: z.string(),
  wipLimit: z.number().nullable(),
  inProgress: z.number(),
  columns: z.array(z.object({ id: z.string(), name: z.string(), state, wipLimit: z.number().nullable(), workItems: z.array(card) })),
});
const workItemParams = z.object({ workItemId: z.string() });
const refusals = { 401: problem, 403: problem, 404: problem, 409: problem, 422: problem };
const done = { 204: noContent, ...refusals };

/** A Board and the Work Items on it. Each write is exactly one domain command. */
export const boardRoutes =
  (context: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, now } = context;

    app.get(
      "/v1/boards/:boardId",
      {
        schema: {
          summary: "A Board: its Columns in order, each with its queue of Work Items, top first",
          params: z.object({ boardId: z.string() }),
          response: { 200: boardView, 401: problem, 404: problem },
        },
      },
      async (request, reply) => {
        const member = await signedIn(context, request, reply);
        if (member === undefined) return reply;
        const view = await loadBoardView(db, request.params.boardId, member, now());
        // A Board the Member cannot see does not exist for them.
        return view ?? reply.code(404).send({ error: "No such Board" });
      },
    );

    app.post(
      "/v1/boards/:boardId/work-items",
      {
        schema: {
          summary: "Add a Work Item at the bottom of one of this Board's Columns",
          params: z.object({ boardId: z.string() }),
          body: z.object({ columnId: z.string(), title: z.string(), description: z.string().optional(), parentId: z.string().optional() }).strict(),
          response: { 201: z.object({ id: z.string() }), ...refusals },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { columnId, title, description, parentId } = request.body;
        const column = await db.selectFrom("columns").select("board_id").where("id", "=", columnId).executeTakeFirst();
        if (column?.board_id !== request.params.boardId) {
          return reply.code(422).send({ error: "That Column is not on this Board", refusal: "invalid" });
        }
        const result = await perform(context, request, reply, actor, {
          kind: "addWorkItem",
          workItemId: uuidv7(now()),
          columnId,
          title,
          parentId: parentId ?? null,
          ...(description === undefined ? {} : { description }),
        });
        if (!result.ok) return reply;
        // From History, so a retry with the same Idempotency-Key answers with the Work Item first added.
        const added = result.history.find((h): h is Extract<HistoryEntry, { kind: "workItemAdded" }> => h.kind === "workItemAdded")!;
        return reply.code(201).send({ id: added.workItemId });
      },
    );

    app.patch(
      "/v1/work-items/:workItemId",
      {
        schema: {
          summary: "Edit a Work Item's title or description",
          params: workItemParams,
          body: z.object({ title: text.optional(), description: z.string().optional() }).strict(),
          response: done,
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { title, description } = request.body;
        const result = await perform(context, request, reply, actor, {
          kind: "editWorkItem",
          workItemId: request.params.workItemId,
          ...(title === undefined ? {} : { title }),
          ...(description === undefined ? {} : { description }),
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/work-items/:workItemId/move",
      {
        schema: {
          summary: "Move a Work Item to a Column of its Board: to the bottom, or before another Work Item",
          params: workItemParams,
          body: z.object({ columnId: z.string(), beforeWorkItemId: z.string().optional() }).strict(),
          response: done,
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { columnId, beforeWorkItemId } = request.body;
        const result = await perform(context, request, reply, actor, {
          kind: "moveWorkItem",
          workItemId: request.params.workItemId,
          columnId,
          ...(beforeWorkItemId === undefined ? {} : { beforeWorkItemId }),
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/work-items/:workItemId/reorder",
      {
        schema: {
          summary: "Place a Work Item before another in its Column, or at the bottom when beforeWorkItemId is null",
          params: workItemParams,
          body: z.object({ beforeWorkItemId: z.string().nullable() }).strict(),
          response: done,
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "reorderWorkItem",
          workItemId: request.params.workItemId,
          beforeWorkItemId: request.body.beforeWorkItemId,
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );
  };

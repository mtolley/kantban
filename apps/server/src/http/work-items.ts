import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { uuidv7 } from "../ids.ts";
import { searchWorkItems, loadBoardMetrics, loadWorkItem, loadWorkItemHistory, loadWorkItemMetrics, loadWorkItemTree } from "../views/work-item.ts";
import { noContent, perform, problem, signedIn, type Context } from "./context.ts";

const state = z.enum(["Not Started", "In Progress", "Done"]);
const member = z.object({ id: z.string(), name: z.string() });
const summary = z.object({ id: z.string(), title: z.string(), state, level: z.string(), visibility: z.enum(["full", "summary"]) });
const metrics = z.object({
  cycleTimeMs: z.number().nullable(),
  ageMs: z.number().nullable(),
  reopens: z.number(),
  openDependencyAgesMs: z.array(z.number()),
});
const linked = z.object({ id: z.string(), open: z.boolean(), workItem: summary.nullable() });
const workItem = summary.extend({
  metrics,
  parent: summary.nullable(),
  children: z.array(summary),
  details: z
    .object({
      description: z.string(),
      boardId: z.string(),
      boardName: z.string(),
      organizationId: z.string(),
      columnId: z.string(),
      archived: z.boolean(),
      owners: z.array(member),
      waitingOn: z.array(linked),
      neededBy: z.array(linked),
    })
    .nullable(),
});
type Tree = z.infer<typeof summary> & { ageMs: number | null; cycleTimeMs: number | null; openDependencies: number; children: Tree[] };
const tree: z.ZodType<Tree> = summary.extend({
  ageMs: z.number().nullable(),
  cycleTimeMs: z.number().nullable(),
  openDependencies: z.number(),
  get children() {
    return z.array(tree);
  },
});
// A schema that refers to itself must be named, so the OpenAPI document can refer to it as a component.
z.globalRegistry.add(tree, { id: "WorkItemTree" });
const historyEntry = z.object({ position: z.number(), at: z.string(), actor: member, kind: z.string(), change: z.record(z.string(), z.unknown()) });
const boardMetrics = z.object({
  from: z.string(),
  to: z.string(),
  throughput: z.number(),
  wip: z.number(),
  breaches: z.number(),
  openDependencyAgesMs: z.array(z.number()),
  cycleTimesMs: z.array(z.number()),
});
const instant = z.iso.datetime({ offset: true });
const params = z.object({ workItemId: z.string() });
const refusals = { 401: problem, 403: problem, 404: problem, 409: problem, 422: problem };
const done = { 204: noContent, ...refusals };
const DAY = 24 * 60 * 60 * 1000;

/** Reading Work Items and their flow, and the commands on a Work Item beyond moving and editing it. */
export const workItemRoutes =
  (context: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, now } = context;
    const missing = { error: "No such Work Item" };

    app.get(
      "/v1/work-items",
      {
        schema: {
          summary: "Find Work Items by title on the Boards you can see, optionally at one Level; at most 20",
          querystring: z.object({ search: z.string().min(1), levelId: z.string().optional() }),
          response: { 200: z.array(summary.extend({ boardName: z.string() })), 401: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        return searchWorkItems(db, actor, request.query.search, request.query.levelId);
      },
    );

    app.get(
      "/v1/work-items/:workItemId",
      {
        schema: {
          summary: "A Work Item with its parent, children and metrics; its details too if you can see its Board",
          params,
          response: { 200: workItem, 401: problem, 404: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        return (await loadWorkItem(db, request.params.workItemId, actor, now())) ?? reply.code(404).send(missing);
      },
    );

    app.get(
      "/v1/work-items/:workItemId/tree",
      {
        schema: {
          summary: "A Work Item and everything below it that you may see, as summaries: the portfolio drill-down",
          params,
          response: { 200: tree, 401: problem, 404: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        return (await loadWorkItemTree(db, request.params.workItemId, actor, now())) ?? reply.code(404).send(missing);
      },
    );

    app.get(
      "/v1/work-items/:workItemId/metrics",
      {
        schema: { summary: "A Work Item's Cycle Time, Age, Reopens and open Dependencies", params, response: { 200: metrics, 401: problem, 404: problem } },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        return (await loadWorkItemMetrics(db, request.params.workItemId, actor, now())) ?? reply.code(404).send(missing);
      },
    );

    app.get(
      "/v1/work-items/:workItemId/history",
      {
        schema: {
          summary: "A Work Item's History, oldest first; needs sight of its Board",
          params,
          response: { 200: z.array(historyEntry), 401: problem, 403: problem, 404: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const history = await loadWorkItemHistory(db, request.params.workItemId, actor);
        if (history === undefined) return reply.code(404).send(missing);
        if (history === "hidden") return reply.code(403).send({ error: "You can see only a summary of this Work Item", refusal: "forbidden" });
        return history;
      },
    );

    app.get(
      "/v1/boards/:boardId/metrics",
      {
        schema: {
          summary: "A Board's Throughput, Cycle Times, WIP, Breaches and open Dependencies for a period (by default the last 30 days)",
          params: z.object({ boardId: z.string() }),
          querystring: z.object({ from: instant.optional(), to: instant.optional() }),
          response: { 200: boardMetrics, 401: problem, 404: problem, 422: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const to = request.query.to === undefined ? now() : new Date(request.query.to);
        const from = request.query.from === undefined ? new Date(to.getTime() - 30 * DAY) : new Date(request.query.from);
        if (from >= to) return reply.code(422).send({ error: "The period must start before it ends", refusal: "invalid" });
        return (await loadBoardMetrics(db, request.params.boardId, actor, from, to)) ?? reply.code(404).send({ error: "No such Board" });
      },
    );

    app.post(
      "/v1/work-items/:workItemId/owners",
      { schema: { summary: "Add an Owner to a Work Item", params, body: z.object({ memberId: z.string() }).strict(), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "addOwner", workItemId: request.params.workItemId, memberId: request.body.memberId });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.delete(
      "/v1/work-items/:workItemId/owners/:memberId",
      { schema: { summary: "Remove an Owner from a Work Item", params: params.extend({ memberId: z.string() }), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const { workItemId, memberId } = request.params;
        const result = await perform(context, request, reply, actor, { kind: "removeOwner", workItemId, memberId });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/work-items/:workItemId/archive",
      { schema: { summary: "Archive a Work Item: hidden and out of all metrics, but kept in History; its children are detached", params, response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "archiveWorkItem", workItemId: request.params.workItemId });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.put(
      "/v1/work-items/:workItemId/parent",
      {
        schema: {
          summary: "Give a Work Item a parent at the next Level up, or none when parentId is null",
          params,
          body: z.object({ parentId: z.string().nullable() }).strict(),
          response: done,
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "reparentWorkItem",
          workItemId: request.params.workItemId,
          parentId: request.body.parentId,
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/work-items/:workItemId/hand-over",
      {
        schema: {
          summary: "Move a Work Item to another Board at the same Level; it lands in the first Column for its State",
          params,
          body: z.object({ boardId: z.string() }).strict(),
          response: done,
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "moveWorkItemToBoard",
          workItemId: request.params.workItemId,
          boardId: request.body.boardId,
        });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );

    app.post(
      "/v1/work-items/:workItemId/dependencies",
      {
        schema: {
          summary: "Flag that this Work Item needs another to finish first",
          params,
          body: z.object({ dependsOnId: z.string() }).strict(),
          response: { 201: z.object({ id: z.string() }), ...refusals },
        },
      },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, {
          kind: "addDependency",
          dependencyId: uuidv7(now()),
          dependentId: request.params.workItemId,
          dependsOnId: request.body.dependsOnId,
        });
        if (!result.ok) return reply;
        // From History, so a retry with the same Idempotency-Key answers with the Dependency first added.
        const added = result.history.find((h) => h.kind === "dependencyAdded") as { dependencyId: string };
        return reply.code(201).send({ id: added.dependencyId });
      },
    );

    app.delete(
      "/v1/dependencies/:dependencyId",
      { schema: { summary: "Remove a Dependency", params: z.object({ dependencyId: z.string() }), response: done } },
      async (request, reply) => {
        const actor = await signedIn(context, request, reply);
        if (actor === undefined) return reply;
        const result = await perform(context, request, reply, actor, { kind: "removeDependency", dependencyId: request.params.dependencyId });
        return result.ok ? reply.code(204).send(null) : reply;
      },
    );
  };

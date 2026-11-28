import swagger from "@fastify/swagger";
import Fastify, { type FastifyInstance } from "fastify";
import { jsonSchemaTransform, jsonSchemaTransformObject, serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { sql } from "kysely";
import type { Db } from "./db/connect.ts";
import { accountRoutes } from "./http/accounts.ts";
import { adminRoutes } from "./http/admin.ts";
import { boardRoutes } from "./http/boards.ts";
import { eventRoutes } from "./http/events.ts";
import type { Context } from "./http/context.ts";
import type { BoardChanges } from "./live/board-changes.ts";
import { installRoutes } from "./http/install.ts";
import { personalAccessTokenRoutes } from "./http/personal-access-tokens.ts";
import { sessionRoutes } from "./http/session.ts";
import { workItemRoutes } from "./http/work-items.ts";

/** The HTTP application. Everything it needs is passed in, so tests and the real server build it the same way. */
export function buildApp({
  db,
  now = () => new Date(),
  trustedProxies = [],
  changes,
  heartbeatMs = 30_000,
}: {
  db: Db;
  now?: () => Date;
  /** Proxies whose X-Forwarded-For is believed, so lockout sees each client's real address. */
  trustedProxies?: string[];
  /** Hears of committed changes to Boards; without it, Boards' event streams are unavailable. */
  changes?: BoardChanges;
  /** How often an open event stream re-checks access and keeps its connection alive. */
  heartbeatMs?: number;
}): FastifyInstance {
  const app = Fastify({ trustProxy: trustedProxies.length > 0 ? trustedProxies : false }).withTypeProvider<ZodTypeProvider>();
  // Zod schemas validate requests and responses and generate the OpenAPI document, so it cannot drift from the code.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  void app.register(swagger, {
    openapi: { info: { title: "kantban", version: "1" } },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });

  const context: Context = { db, now };
  // Routes are registered after the OpenAPI plugin so that it sees every one of them.
  void app.register(async (routes) => {
    routes.get("/health", { schema: { summary: "Whether kantban and its database are up" } }, async (_request, reply) => {
      try {
        await sql`SELECT 1`.execute(db);
        return { status: "ok", database: "ok" };
      } catch {
        return reply.code(503).send({ status: "unavailable", database: "unreachable" });
      }
    });
    await routes.register(sessionRoutes(context));
    await routes.register(accountRoutes(context));
    await routes.register(personalAccessTokenRoutes(context));
    await routes.register(boardRoutes(context));
    await routes.register(eventRoutes(context, changes, heartbeatMs));
    await routes.register(workItemRoutes(context));
    await routes.register(adminRoutes(context));
    await routes.register(installRoutes(context));
  });
  app.get("/v1/openapi.json", { schema: { hide: true } }, async () => app.swagger());

  return app;
}

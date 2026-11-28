import fastifyStatic from "@fastify/static";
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
  webRoot,
  evaluation = false,
}: {
  db: Db;
  now?: () => Date;
  /** Proxies whose X-Forwarded-For is believed, so lockout sees each client's real address. */
  trustedProxies?: string[];
  /** Hears of committed changes to Boards; without it, Boards' event streams are unavailable. */
  changes?: BoardChanges;
  /** How often an open event stream re-checks access and keeps its connection alive. */
  heartbeatMs?: number;
  /** The directory holding the built web app; without it, only the API is served. */
  webRoot?: string;
  /** True when running on the embedded database, so the web app can say this install is for evaluation. */
  evaluation?: boolean;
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

  const context: Context = { db, now, evaluation };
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

  if (webRoot !== undefined) {
    // The web app keeps its token in sessionStorage (ADR 0008), so the page may run only kantban's own scripts.
    const pageHeaders = {
      "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    };
    void app.register(fastifyStatic, {
      root: webRoot,
      wildcard: false,
      setHeaders: (response, path) => {
        // Built assets carry a hash of their content in their name, so they can be cached for good.
        if (path.includes("/assets/")) void response.header("cache-control", "public, max-age=31536000, immutable");
        else for (const [name, value] of Object.entries(pageHeaders)) void response.header(name, value);
      },
    });
    // Any other address belongs to the web app's own router, which is given its one page.
    app.setNotFoundHandler((request, reply) => {
      const forThePage = request.method === "GET" && !request.url.startsWith("/v1/") && !request.url.startsWith("/assets/");
      return forThePage ? reply.headers(pageHeaders).sendFile("index.html") : reply.code(404).send({ error: "Not found" });
    });
  } else {
    app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: "Not found" }));
  }

  return app;
}

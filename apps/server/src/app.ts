import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "kysely";
import type { Db } from "./db/connect.ts";

/** The HTTP application. Everything it needs is passed in, so tests and the real server build it the same way. */
export function buildApp({ db }: { db: Db }): FastifyInstance {
  const app = Fastify();

  app.get("/health", async (_request, reply) => {
    try {
      await sql`SELECT 1`.execute(db);
      return { status: "ok", database: "ok" };
    } catch {
      return reply.code(503).send({ status: "unavailable", database: "unreachable" });
    }
  });

  return app;
}

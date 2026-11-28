import type { ServerResponse } from "node:http";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { BoardChanges } from "../live/board-changes.ts";
import { authenticate, stillConfirmed } from "../tokens.ts";
import { canViewBoard } from "../views/board.ts";
import { bearerToken, problem, signedIn, type Context } from "./context.ts";

/**
 * A Board's live updates as Server-Sent Events (ADR 0009). An event says only that the Board changed: the client
 * fetches the Board again on `ready` and on each `changed`. Access is re-checked before every event and on each
 * heartbeat, and the stream ends with `accessEnded` once it fails.
 */
export const eventRoutes =
  (context: Context, changes: BoardChanges | undefined, heartbeatMs: number): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, now } = context;
    const open = new Set<() => void>();
    // Streams never finish on their own, so closing the server ends them.
    app.addHook("preClose", async () => {
      for (const end of open) end();
    });

    app.get(
      "/v1/boards/:boardId/events",
      {
        schema: {
          summary: "Server-Sent Events saying this Board changed: `ready` on opening, then `changed`, and `accessEnded` before closing",
          description:
            "Read with fetch, sending the Authorization header. Fetch the Board on `ready` and after each `changed` " +
            "(grouping changes that arrive together); there is no replay. A comment line is sent as a heartbeat.",
          params: z.object({ boardId: z.string() }),
          response: { 401: problem, 404: problem, 503: problem },
        },
      },
      async (request, reply) => {
        const member = await signedIn(context, request, reply);
        if (member === undefined) return reply;
        const { boardId } = request.params;
        if (!(await canViewBoard(db, boardId, member))) return reply.code(404).send({ error: "No such Board" });
        if (changes === undefined) return reply.code(503).send({ error: "Live updates are not running" });
        const token = bearerToken(request)!;

        reply.hijack();
        const raw: ServerResponse = reply.raw;
        raw.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        const send = (event: string, data: object) => raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

        // Checks and writes happen one at a time; changes that arrive meanwhile are sent as one event.
        let pending: { position: number | null } | undefined;
        let heartbeatDue = false;
        let busy = false;
        let ended = false;
        const stillAllowed = async () =>
          (await authenticate(db, token, now(), { use: false })) === member &&
          (await stillConfirmed(db, token, now())) &&
          (await canViewBoard(db, boardId, member));
        const pump = async () => {
          if (busy || ended) return;
          busy = true;
          try {
            while (!ended && (pending !== undefined || heartbeatDue)) {
              const change = pending;
              pending = undefined;
              heartbeatDue = false;
              if (!(await stillAllowed())) {
                if (!ended) send("accessEnded", {});
                end();
                return;
              }
              if (ended) return;
              if (change === undefined) raw.write(": heartbeat\n\n");
              else send("changed", change);
            }
          } catch (error) {
            request.log.error(error, "Board event stream failed");
            end();
          } finally {
            busy = false;
          }
        };

        const unsubscribe = changes.subscribe(boardId, (position) => {
          // A position of null means changes may have been missed, which outranks any one position.
          const before = pending?.position;
          pending = { position: before === undefined ? position : before === null || position === null ? null : Math.max(before, position) };
          void pump();
        });
        const heartbeat = setInterval(() => {
          heartbeatDue = true;
          void pump();
        }, heartbeatMs);
        function end() {
          if (ended) return;
          ended = true;
          clearInterval(heartbeat);
          unsubscribe();
          open.delete(end);
          raw.end();
        }
        open.add(end);
        raw.on("close", end);
        send("ready", {});
      },
    );
  };

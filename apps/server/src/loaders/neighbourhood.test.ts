import fc from "fast-check";
import { neighbourhood } from "@kantban/domain";
import { command, snapshot } from "@kantban/domain/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Db } from "../db/connect.ts";
import { seedSnapshot } from "../db/store.ts";
import { canonical } from "../test/canonical.ts";
import { freshDatabase } from "../test/database.ts";
import { loadNeighbourhood } from "./neighbourhood.ts";

let db: Db;
beforeAll(async () => {
  db = await freshDatabase();
});
afterAll(async () => {
  await db.destroy();
});

class Rollback extends Error {}

describe("Loading neighbourhoods", () => {
  test("Postgres loads exactly the domain's neighbourhood for any command", async () => {
    await fc.assert(
      fc.asyncProperty(snapshot, fc.array(command, { minLength: 1, maxLength: 5 }), async (s, commands) => {
        const whole = canonical(s);
        await db
          .transaction()
          .execute(async (tx) => {
            await seedSnapshot(tx, whole);
            for (const c of commands) expect(await loadNeighbourhood(tx, c)).toEqual(neighbourhood(whole, c));
            throw new Rollback();
          })
          .catch((e) => {
            if (!(e instanceof Rollback)) throw e;
          });
      }),
      { numRuns: 60 },
    );
  });
});

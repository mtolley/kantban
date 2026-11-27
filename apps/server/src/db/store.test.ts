import fc from "fast-check";
import { snapshot } from "@kantban/domain/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { canonical } from "../test/canonical.ts";
import { freshDatabase } from "../test/database.ts";
import type { Db } from "./connect.ts";
import { readSnapshot, seedSnapshot } from "./store.ts";

let db: Db;
beforeAll(async () => {
  db = await freshDatabase();
});
afterAll(async () => {
  await db.destroy();
});

describe("Storing Snapshots", () => {
  test("a Snapshot written to Postgres reads back unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(snapshot, async (s) => {
        await db.transaction().execute(async (tx) => {
          await seedSnapshot(tx, s);
          expect(await readSnapshot(tx)).toEqual(canonical(s));
          throw new Rollback();
        }).catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
      }),
      { numRuns: 40 },
    );
  });
});

class Rollback extends Error {}

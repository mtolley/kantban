import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import type { Db } from "./db/connect.ts";
import { freshDatabase } from "./test/database.ts";

let db: Db;
beforeAll(async () => {
  db = await freshDatabase();
});
afterAll(async () => {
  await db.destroy();
});

describe("Health", () => {
  test("reports healthy when the database answers", async () => {
    const app = buildApp({ db });
    const response = await app.inject({ method: "GET", url: "/health" });
    expect([response.statusCode, response.json()]).toEqual([200, { status: "ok", database: "ok" }]);
    await app.close();
  });
});

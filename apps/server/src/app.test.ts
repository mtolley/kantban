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

describe("Serving the web app", () => {
  test("serves its files, and its page for any address that is not the API's", async () => {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const webRoot = await mkdtemp(join(tmpdir(), "kantban-web-"));
    await mkdir(join(webRoot, "assets"));
    await writeFile(join(webRoot, "index.html"), "<!doctype html><title>kantban</title>");
    await writeFile(join(webRoot, "assets", "app-abc123.js"), "console.log('kantban')");
    const app = buildApp({ db, webRoot });
    const get = (url: string) => app.inject({ method: "GET", url });
    const [home, deep, asset, unknownApi, missingAsset] = [await get("/"), await get("/boards/b1"), await get("/assets/app-abc123.js"), await get("/v1/nothing"), await get("/assets/nope.js")];
    expect([home.body, deep.body, asset.body, unknownApi.statusCode, unknownApi.json().error, missingAsset.statusCode]).toEqual([
      "<!doctype html><title>kantban</title>",
      "<!doctype html><title>kantban</title>",
      "console.log('kantban')",
      404,
      "Not found",
      404,
    ]);
    // The page may run only its own scripts, and is never cached, so a new version is picked up at once.
    expect([deep.headers["content-security-policy"], deep.headers["cache-control"], asset.headers["cache-control"]]).toEqual([
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "no-cache",
      "public, max-age=31536000, immutable",
    ]);
    await app.close();
  });
});

import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { inject } from "vitest";
import { connect, migrateToLatest, type Db } from "../db/connect.ts";
import { connectEmbedded } from "../db/embedded.ts";

/** A brand-new, migrated database copied from the template: a few milliseconds each. */
export async function freshDatabase(): Promise<Db> {
  if (EMBEDDED) {
    // KANTBAN_TEST_DATABASE=embedded runs the suite against the embedded database of the evaluation distribution.
    const { db } = await connectEmbedded();
    await migrateToLatest(db);
    return db;
  }
  return connect(await freshDatabaseUrl());
}

export const EMBEDDED = process.env.KANTBAN_TEST_DATABASE === "embedded";

/** The address of a brand-new, migrated database, for tests that need their own connections to it. */
export async function freshDatabaseUrl(): Promise<string> {
  const url = new URL(inject("postgresUrl"));
  // Copying a template needs nobody connected to it, so administer from the default database.
  url.pathname = "/postgres";
  const admin = connect(url.toString());
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE kantban_template`.execute(admin);
  await admin.destroy();
  url.pathname = `/${name}`;
  return url.toString();
}

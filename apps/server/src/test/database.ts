import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { inject } from "vitest";
import { connect, type Db } from "../db/connect.ts";

/** A brand-new, migrated database copied from the template: a few milliseconds each. */
export async function freshDatabase(): Promise<Db> {
  return connect(await freshDatabaseUrl());
}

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

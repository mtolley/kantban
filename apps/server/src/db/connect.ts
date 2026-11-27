import { Kysely, PostgresDialect } from "kysely";
import { Migrator, type Migration } from "kysely/migration";
import pg from "pg";
import * as initial from "./migrations/0001-initial.ts";
import * as signIn from "./migrations/0002-sign-in.ts";
import type { Database } from "./schema.ts";

export type Db = Kysely<Database>;

export function connect(connectionString: string): Db {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }) });
}

const migrations: Record<string, Migration> = { "0001-initial": initial, "0002-sign-in": signIn };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the migrator works on any schema
export async function migrateToLatest(db: Kysely<any>): Promise<void> {
  const { error } = await new Migrator({ db, provider: { getMigrations: async () => migrations } }).migrateToLatest();
  if (error !== undefined) throw error;
}

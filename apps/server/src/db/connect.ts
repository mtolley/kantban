import { Kysely, PostgresDialect } from "kysely";
import { Migrator, type Migration } from "kysely/migration";
import pg from "pg";
import * as initial from "./migrations/0001-initial.ts";
import * as signIn from "./migrations/0002-sign-in.ts";
import * as credentialVersions from "./migrations/0003-credential-versions.ts";
import * as names from "./migrations/0004-names.ts";
import * as historyLookups from "./migrations/0005-history-lookups.ts";
import * as personalAccessTokens from "./migrations/0006-personal-access-tokens.ts";
import * as loginMode from "./migrations/0007-login-mode.ts";
import type { Database } from "./schema.ts";

export type Db = Kysely<Database>;

export function connect(connectionString: string): Db {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }) });
}

const migrations: Record<string, Migration> = {
  "0001-initial": initial,
  "0002-sign-in": signIn,
  "0003-credential-versions": credentialVersions,
  "0004-names": names,
  "0005-history-lookups": historyLookups,
  "0006-personal-access-tokens": personalAccessTokens,
  "0007-login-mode": loginMode,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the migrator works on any schema
export async function migrateToLatest(db: Kysely<any>): Promise<void> {
  const { error } = await new Migrator({ db, provider: { getMigrations: async () => migrations } }).migrateToLatest();
  if (error !== undefined) throw error;
}

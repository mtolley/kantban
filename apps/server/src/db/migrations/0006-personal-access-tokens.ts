import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    -- A Personal Access Token has an identity to list and revoke it by, and a name its Member chose.
    ALTER TABLE tokens ADD COLUMN id text COLLATE "C", ADD COLUMN name text;
    CREATE UNIQUE INDEX tokens_id ON tokens (id) WHERE id IS NOT NULL;
  `.execute(db);
}

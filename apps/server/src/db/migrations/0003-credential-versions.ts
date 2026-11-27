import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    -- Every password change, reset or disable moves an account to a new credential version; a token is good
    -- only for the version it was issued under, so no race can leave an old password with a working Session.
    ALTER TABLE local_accounts ADD COLUMN credential_version integer NOT NULL DEFAULT 0;
    ALTER TABLE tokens ADD COLUMN credential_version integer;
    ALTER TABLE grants ADD CONSTRAINT grants_role CHECK (role IN ('Viewer', 'Contributor', 'Board Manager', 'Organization Administrator'));
  `.execute(db);
}

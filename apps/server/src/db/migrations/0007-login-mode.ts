import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    -- Install-wide settings: exactly one row.
    CREATE TABLE install (
      only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
      login_mode text NOT NULL DEFAULT 'local',
      -- { issuer, clientId, clientSecret, redirectUri, scopes }, or null until a System Administrator sets it.
      identity_provider jsonb
    );
    INSERT INTO install DEFAULT VALUES;
    -- Who a Member is at the identity provider. The subject is null until they first sign in: a Grant made by
    -- email, or a migrated Local Account, waits here to be claimed by a verified email.
    CREATE TABLE oidc_identities (
      member_id text COLLATE "C" PRIMARY KEY,
      subject text,
      email text,
      name text
    );
    CREATE UNIQUE INDEX oidc_identities_subject ON oidc_identities (subject) WHERE subject IS NOT NULL;
    CREATE UNIQUE INDEX oidc_identities_email ON oidc_identities (lower(email)) WHERE email IS NOT NULL;
    -- Sign-ins begun at the identity provider and not yet finished; each can be finished once.
    CREATE TABLE oidc_sign_ins (
      state_hash text PRIMARY KEY,
      nonce text NOT NULL,
      code_verifier text NOT NULL,
      created_at timestamptz NOT NULL
    );
    -- A Session begun through the identity provider is re-confirmed there from time to time.
    ALTER TABLE tokens ADD COLUMN idp_refresh_token text, ADD COLUMN idp_checked_at timestamptz;
  `.execute(db);
}

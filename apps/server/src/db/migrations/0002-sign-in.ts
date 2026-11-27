import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE local_accounts (
      member_id text COLLATE "C" PRIMARY KEY,
      username text NOT NULL,
      -- Null until the server sets the first password, in the same transaction that creates the account.
      password_hash text,
      disabled boolean NOT NULL DEFAULT false
    );
    CREATE UNIQUE INDEX local_accounts_username ON local_accounts (lower(username));
    -- Sessions and Personal Access Tokens (ADR 0008): only a hash of each token is kept.
    CREATE TABLE tokens (
      hash text PRIMARY KEY,
      member_id text COLLATE "C" NOT NULL,
      kind text NOT NULL,
      created_at timestamptz NOT NULL,
      last_used_at timestamptz NOT NULL,
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX tokens_member ON tokens (member_id);
    -- Sign-ins are not changes to the enterprise, so they are logged here rather than in History.
    CREATE TABLE sign_in_log (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL,
      username text NOT NULL,
      address text NOT NULL,
      member_id text COLLATE "C",
      succeeded boolean NOT NULL
    );
    CREATE INDEX sign_in_log_attempts ON sign_in_log (lower(username), address, at);
  `.execute(db);
}

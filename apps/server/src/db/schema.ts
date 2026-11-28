import type { ColumnType, Generated } from "kysely";

/** The Postgres tables, as Kysely sees them. Identities are text compared byte-wise (COLLATE "C"). */
export interface Database {
  organizations: { id: string; parent_id: string | null; path: string; name: string };
  system_administrators: { member_id: string };
  grants: { id: string; member_id: string; organization_id: string; role: string; delegable: boolean };
  level_schemes: { id: string; organization_id: string; levels: ColumnType<{ id: string; name: string }[], string, string> };
  boards: { id: string; name: string; organization_id: string; level_id: string; wip_limit: number | null };
  columns: { id: string; board_id: string; position: number; name: string; state: string; wip_limit: number | null };
  work_items: {
    id: string;
    board_id: string;
    column_id: string;
    parent_id: string | null;
    archived: boolean;
    rank: string;
    title: string;
    description: string;
    owners: string[];
  };
  dependencies: { id: string; dependent_id: string; depends_on_id: string };
  history: {
    id: Generated<string>;
    at: ColumnType<Date, Date, never>;
    actor: string;
    kind: string;
    payload: ColumnType<unknown, string, never>;
    work_item_id: string | null;
    board_id: string | null;
    organization_id: string | null;
  };
  local_accounts: {
    member_id: string;
    username: string;
    password_hash: string | null;
    disabled: ColumnType<boolean, boolean | undefined, boolean>;
    credential_version: ColumnType<number, number | undefined, number>;
  };
  tokens: {
    hash: string;
    member_id: string;
    kind: string;
    created_at: Date;
    last_used_at: Date;
    expires_at: Date;
    credential_version: number | null;
    /** Personal Access Tokens only. */
    id: string | null;
    name: string | null;
    /** Sessions begun through the identity provider only. */
    idp_refresh_token: string | null;
    idp_checked_at: Date | null;
  };
  install: {
    only_row: Generated<boolean>;
    login_mode: string;
    identity_provider: ColumnType<IdentityProviderSettings | null, string | null, string | null>;
  };
  oidc_identities: { member_id: string; subject: string | null; email: string | null; name: string | null };
  oidc_sign_ins: { state_hash: string; nonce: string; code_verifier: string; created_at: Date };
  sign_in_log: { id: Generated<string>; at: Date; username: string; address: string; member_id: string | null; succeeded: boolean };
  idempotency_keys: {
    key: string;
    actor: string;
    outcome: ColumnType<unknown, string, never>;
    created_at: ColumnType<Date, Date, never>;
  };
}

/** How kantban reaches the install's OpenID Connect identity provider. */
export type IdentityProviderSettings = { issuer: string; clientId: string; clientSecret: string; redirectUri: string; scopes: string };

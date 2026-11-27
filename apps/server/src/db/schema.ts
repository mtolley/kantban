import type { ColumnType, Generated } from "kysely";

/** The Postgres tables, as Kysely sees them. Identities are text compared byte-wise (COLLATE "C"). */
export interface Database {
  organizations: { id: string; parent_id: string | null; path: string };
  system_administrators: { member_id: string };
  grants: { id: string; member_id: string; organization_id: string; role: string; delegable: boolean };
  level_schemes: { id: string; organization_id: string; levels: string[] };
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
  idempotency_keys: {
    key: string;
    actor: string;
    outcome: ColumnType<unknown, string, never>;
    created_at: ColumnType<Date, Date, never>;
  };
}

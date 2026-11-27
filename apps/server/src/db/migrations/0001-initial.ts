import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE EXTENSION IF NOT EXISTS ltree`.execute(db);
  // Foreign keys are deferred to commit, so one command's changes can be written in any order.
  await sql`
    CREATE TABLE organizations (
      id text COLLATE "C" PRIMARY KEY,
      parent_id text COLLATE "C" REFERENCES organizations DEFERRABLE INITIALLY DEFERRED,
      path ltree NOT NULL
    );
    CREATE INDEX organizations_path ON organizations USING gist (path);
    CREATE TABLE system_administrators (member_id text COLLATE "C" PRIMARY KEY);
    CREATE TABLE grants (
      id text COLLATE "C" PRIMARY KEY,
      member_id text COLLATE "C" NOT NULL,
      organization_id text COLLATE "C" NOT NULL REFERENCES organizations DEFERRABLE INITIALLY DEFERRED,
      role text NOT NULL,
      delegable boolean NOT NULL
    );
    CREATE INDEX grants_member ON grants (member_id);
    CREATE TABLE level_schemes (
      id text COLLATE "C" PRIMARY KEY,
      organization_id text COLLATE "C" NOT NULL UNIQUE REFERENCES organizations DEFERRABLE INITIALLY DEFERRED,
      levels text[] NOT NULL
    );
    CREATE TABLE boards (
      id text COLLATE "C" PRIMARY KEY,
      name text NOT NULL,
      organization_id text COLLATE "C" NOT NULL REFERENCES organizations DEFERRABLE INITIALLY DEFERRED,
      level_id text NOT NULL,
      wip_limit integer
    );
    CREATE TABLE columns (
      id text COLLATE "C" PRIMARY KEY,
      board_id text COLLATE "C" NOT NULL REFERENCES boards DEFERRABLE INITIALLY DEFERRED,
      position integer NOT NULL,
      name text NOT NULL,
      state text NOT NULL,
      wip_limit integer
    );
    CREATE INDEX columns_board ON columns (board_id, position);
    CREATE TABLE work_items (
      id text COLLATE "C" PRIMARY KEY,
      board_id text COLLATE "C" NOT NULL REFERENCES boards DEFERRABLE INITIALLY DEFERRED,
      column_id text COLLATE "C" NOT NULL REFERENCES columns DEFERRABLE INITIALLY DEFERRED,
      parent_id text COLLATE "C" REFERENCES work_items DEFERRABLE INITIALLY DEFERRED,
      archived boolean NOT NULL,
      rank text COLLATE "C" NOT NULL,
      title text NOT NULL,
      description text NOT NULL,
      owners text[] NOT NULL
    );
    CREATE INDEX work_items_board ON work_items (board_id);
    CREATE INDEX work_items_parent ON work_items (parent_id);
    CREATE INDEX work_items_owners ON work_items USING gin (owners);
    CREATE TABLE dependencies (
      id text COLLATE "C" PRIMARY KEY,
      dependent_id text COLLATE "C" NOT NULL REFERENCES work_items DEFERRABLE INITIALLY DEFERRED,
      depends_on_id text COLLATE "C" NOT NULL REFERENCES work_items DEFERRABLE INITIALLY DEFERRED
    );
    CREATE INDEX dependencies_dependent ON dependencies (dependent_id);
    CREATE TABLE history (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL,
      actor text NOT NULL,
      kind text NOT NULL,
      payload jsonb NOT NULL,
      work_item_id text COLLATE "C",
      board_id text COLLATE "C",
      organization_id text COLLATE "C"
    );
    CREATE INDEX history_work_item ON history (work_item_id, id);
    CREATE INDEX history_board ON history (board_id, id);
    CREATE INDEX history_organization ON history (organization_id, id);
    CREATE TABLE idempotency_keys (
      key text PRIMARY KEY,
      actor text NOT NULL,
      outcome jsonb NOT NULL,
      created_at timestamptz NOT NULL
    );
  `.execute(db);
}

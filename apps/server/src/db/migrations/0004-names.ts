import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE organizations ADD COLUMN name text NOT NULL DEFAULT '';
    -- Levels become { id, name }: a stable id for Boards to refer to, and a display name that can change.
    ALTER TABLE level_schemes ADD COLUMN level_list jsonb NOT NULL DEFAULT '[]';
    UPDATE level_schemes
      SET level_list = (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l, 'name', l)), '[]') FROM unnest(levels) AS l);
    ALTER TABLE level_schemes DROP COLUMN levels;
    ALTER TABLE level_schemes RENAME COLUMN level_list TO levels;
  `.execute(db);
}

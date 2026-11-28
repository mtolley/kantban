import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    -- A Dependency's History is found through the Work Item that depends, like the rest of that Work Item's History.
    UPDATE history SET work_item_id = payload->>'dependentId' WHERE kind IN ('dependencyAdded', 'dependencyRemoved');
    -- Idempotency keys are deleted once they are a day old.
    CREATE INDEX idempotency_keys_created_at ON idempotency_keys (created_at);
  `.execute(db);
}

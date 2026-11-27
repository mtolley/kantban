import type { Transaction } from "kysely";
import type { Db } from "./connect.ts";
import type { Database } from "./schema.ts";

/** Postgres errors after which a transaction is simply tried again. */
const RETRYABLE = new Set(["40001" /* serialization failure */, "40P01" /* deadlock */, "23505" /* concurrent key insert */]);
const ATTEMPTS = 10;

/** Runs `work` in a SERIALIZABLE transaction, retrying it from the start on a serialization conflict. */
export async function serializable<T>(db: Db, work: (tx: Transaction<Database>) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction().setIsolationLevel("serializable").execute(work);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= ATTEMPTS || code === undefined || !RETRYABLE.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * attempt));
    }
  }
}

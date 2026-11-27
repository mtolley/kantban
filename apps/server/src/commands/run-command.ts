import { execute, type Command, type HistoryEntry, type MemberId } from "@kantban/domain";
import type { Transaction } from "kysely";
import type { Db } from "../db/connect.ts";
import type { Database } from "../db/schema.ts";
import { appendHistory, reviveHistory, writeChanges } from "../db/store.ts";
import { loadNeighbourhood } from "../loaders/neighbourhood.ts";

/** Server-only work done in a command's transaction once the domain has accepted it. */
export type Alongside = (tx: Transaction<Database>) => Promise<void>;

export type CommandResult = { ok: true; history: HistoryEntry[] } | { ok: false; reason: string };

/** Postgres errors after which the whole command is simply tried again. */
const RETRYABLE = new Set(["40001" /* serialization failure */, "40P01" /* deadlock */, "23505" /* concurrent key insert */]);
const ATTEMPTS = 10;

/**
 * Runs one command: load its neighbourhood (ADR 0007), let the domain decide, and write what changed with its
 * History, all in one SERIALIZABLE transaction, retried on conflict. With an idempotency key, a repeat returns
 * the first outcome and changes nothing.
 */
export async function runCommand(
  db: Db,
  actor: MemberId,
  command: Command,
  options: {
    at?: Date;
    idempotencyKey?: string;
    /** Server-only work (e.g. storing a password hash) done in the same transaction when the domain accepts the command. */
    alongside?: Alongside;
  } = {},
): Promise<CommandResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db
        .transaction()
        .setIsolationLevel("serializable")
        .execute(async (tx) => {
          const { idempotencyKey } = options;
          if (idempotencyKey !== undefined) {
            const seen = await tx.selectFrom("idempotency_keys").selectAll().where("key", "=", idempotencyKey).executeTakeFirst();
            if (seen !== undefined) {
              if (seen.actor !== actor) return { ok: false, reason: "That idempotency key belongs to someone else" };
              return revive(seen.outcome as CommandResult);
            }
          }

          const before = await loadNeighbourhood(tx, command);
          const outcome = execute(before, actor, command, options.at ?? new Date());
          const result: CommandResult = outcome.ok ? { ok: true, history: outcome.history } : outcome;
          if (outcome.ok) {
            await writeChanges(tx, before, outcome.snapshot);
            await appendHistory(tx, outcome.history);
            await options.alongside?.(tx);
          }
          if (idempotencyKey !== undefined) {
            await tx
              .insertInto("idempotency_keys")
              .values({ key: idempotencyKey, actor, outcome: JSON.stringify(result), created_at: new Date() })
              .execute();
          }
          return result;
        });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= ATTEMPTS || code === undefined || !RETRYABLE.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * attempt));
    }
  }
}

function revive(stored: CommandResult): CommandResult {
  return stored.ok ? { ok: true, history: stored.history.map(reviveHistory) } : stored;
}

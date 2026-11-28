import { execute, type Command, type HistoryEntry, type MemberId, type Refusal } from "@kantban/domain";
import type { Transaction } from "kysely";
import type { Db } from "../db/connect.ts";
import type { Database } from "../db/schema.ts";
import { appendHistory, reviveHistory, writeChanges } from "../db/store.ts";
import { announceBoardChanges, boardsTouched } from "../live/board-changes.ts";
import { loadNeighbourhood } from "../loaders/neighbourhood.ts";
import { serializable } from "../db/transactions.ts";

/** Server-only work done in a command's transaction once the domain has accepted it. */
export type Alongside = (tx: Transaction<Database>) => Promise<void>;

export type CommandResult = { ok: true; history: HistoryEntry[] } | Refusal;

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
  const at = options.at ?? new Date();
  return serializable(db, async (tx) => {
    const { idempotencyKey } = options;
    if (idempotencyKey !== undefined) {
      // A key older than a day has lapsed: it is forgotten, and the command runs afresh.
      await tx.deleteFrom("idempotency_keys").where("key", "=", idempotencyKey).where("created_at", "<=", keysLapseBefore(at)).execute();
      const seen = await tx.selectFrom("idempotency_keys").selectAll().where("key", "=", idempotencyKey).executeTakeFirst();
      if (seen !== undefined) {
        if (seen.actor !== actor) return { ok: false, reason: "That idempotency key belongs to someone else", refusal: "conflict" };
        return revive(seen.outcome as CommandResult);
      }
    }

    const before = await loadNeighbourhood(tx, command);
    const outcome = execute(before, actor, command, at);
    const result: CommandResult = outcome.ok ? { ok: true, history: outcome.history } : outcome;
    if (outcome.ok) {
      await writeChanges(tx, before, outcome.snapshot);
      const position = await appendHistory(tx, outcome.history);
      // Announced in this transaction, so subscribers on every replica hear of it only once it commits (ADR 0009).
      if (position !== undefined) await announceBoardChanges(tx, await boardsTouched(tx, before, outcome.snapshot), position);
      await options.alongside?.(tx);
    }
    if (idempotencyKey !== undefined) {
      await tx
        .insertInto("idempotency_keys")
        .values({ key: idempotencyKey, actor, outcome: JSON.stringify(result), created_at: at })
        .execute();
    }
    return result;
  });
}

const IDEMPOTENCY_KEY_LIFETIME = 24 * 60 * 60 * 1000;
const keysLapseBefore = (now: Date) => new Date(now.getTime() - IDEMPOTENCY_KEY_LIFETIME);

/** Deletes idempotency keys that are a day old or more; run from time to time so they do not pile up. */
export async function purgeIdempotencyKeys(db: Db, now: Date): Promise<void> {
  await db.deleteFrom("idempotency_keys").where("created_at", "<=", keysLapseBefore(now)).execute();
}

function revive(stored: CommandResult): CommandResult {
  return stored.ok ? { ok: true, history: stored.history.map(reviveHistory) } : stored;
}

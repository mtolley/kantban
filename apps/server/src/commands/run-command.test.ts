import fc from "fast-check";
import { execute, type Command, type HistoryEntry, type Snapshot } from "@kantban/domain";
import { MEMBERS, at, base, command, snapshot } from "@kantban/domain/testing";
import { describe, expect, test } from "vitest";
import { readHistory, readSnapshot, seedSnapshot } from "../db/store.ts";
import { canonical } from "../test/canonical.ts";
import { freshDatabase } from "../test/database.ts";
import { runCommand } from "./run-command.ts";

describe("Running commands against Postgres", () => {
  test("decides and stores exactly what the domain decides, command after command", async () => {
    await fc.assert(
      fc.asyncProperty(
        snapshot,
        fc.array(fc.tuple(command, fc.constantFrom("sam", "sam", "bob", ...MEMBERS)), { minLength: 1, maxLength: 8 }),
        async (s, steps) => {
          const db = await freshDatabase();
          try {
            let memory: Snapshot = canonical(s);
            let history: HistoryEntry[] = [];
            await seedSnapshot(db, memory);
            for (const [c, actor] of steps) {
              const expected = execute(memory, actor, c, at);
              const actual = await runCommand(db, actor, c, { at });
              if (expected.ok) {
                expect(actual).toEqual({ ok: true, history: expected.history });
                memory = canonical(expected.snapshot);
                history = [...history, ...expected.history];
              } else {
                expect(actual).toEqual(expected);
              }
            }
            expect(await readSnapshot(db)).toEqual(memory);
            expect(await readHistory(db)).toEqual(history);
          } finally {
            await db.destroy();
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("Idempotency keys", () => {
  const add: Command = { kind: "addWorkItem", workItemId: "w0", columnId: "b-L3-todo", parentId: null, title: "Retry me" };

  test("repeating a command with the same key returns the first outcome and changes nothing more", async () => {
    const db = await freshDatabase();
    await seedSnapshot(db, base);
    const first = await runCommand(db, "sam", add, { at, idempotencyKey: "k1" });
    const again = await runCommand(db, "sam", { ...add, title: "Different" }, { at, idempotencyKey: "k1" });
    expect([again, (await readHistory(db)).length]).toEqual([first, 1]);
    await db.destroy();
  });

  test("a key cannot be reused by another Member", async () => {
    const db = await freshDatabase();
    await seedSnapshot(db, base);
    await runCommand(db, "sam", add, { at, idempotencyKey: "k1" });
    expect(await runCommand(db, "bob", add, { at, idempotencyKey: "k1" })).toMatchObject({ ok: false });
    await db.destroy();
  });
});

describe("Concurrent commands", () => {
  test("two Work Items added at the same moment to a Column limited to one record exactly one Breach", async () => {
    const db = await freshDatabase();
    await seedSnapshot(db, base);
    await runCommand(db, "sam", { kind: "setWipLimit", boardId: "b-L3", columnId: "b-L3-doing", limit: 1 }, { at });
    for (let round = 0; round < 5; round++) {
      const ids = [`r${round}a`, `r${round}b`];
      await Promise.all(
        ids.map((id) => runCommand(db, "sam", { kind: "addWorkItem", workItemId: id, columnId: "b-L3-doing", parentId: null, title: id }, { at })),
      );
      // Empty the Column again for the next round.
      for (const id of ids) await runCommand(db, "sam", { kind: "moveWorkItem", workItemId: id, columnId: "b-L3-done" }, { at });
    }
    const breaches = (await readHistory(db)).filter((h) => h.kind === "wipLimitBreached");
    expect(breaches).toHaveLength(5);
    await db.destroy();
  });
});

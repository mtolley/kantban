import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { execute, neighbourhood, type Command, type Flow, type Outcome, type Snapshot } from "./index.ts";
import { MEMBERS, at, base, command, pick, snapshot } from "./testing.ts";

/** The parts of `flow` whose identities appear in `among`. */
function restrict(flow: Flow, among: Flow) {
  const has = <T extends { id: string }>(xs: T[]) => new Set(xs.map((x) => x.id));
  const [boards, workItems, dependencies] = [has(among.boards), has(among.workItems), has(among.dependencies)];
  return {
    boards: flow.boards.filter((b) => boards.has(b.id)),
    workItems: flow.workItems.filter((w) => workItems.has(w.id)),
    dependencies: flow.dependencies.filter((d) => dependencies.has(d.id)),
  };
}

function expectSameOutcome(full: Outcome, partial: Outcome, partialBefore: Snapshot) {
  if (!full.ok || !partial.ok) {
    expect(partial).toEqual(full);
    return;
  }
  expect(partial.history).toEqual(full.history);
  expect(partial.snapshot.rights).toEqual(full.snapshot.rights);
  // Everything the partial Snapshot knew about, before or after, must end up exactly as in the full one.
  const known: Flow = {
    ...partial.snapshot.flow,
    boards: [...partialBefore.flow.boards, ...partial.snapshot.flow.boards],
    workItems: [...partialBefore.flow.workItems, ...partial.snapshot.flow.workItems],
    dependencies: [...partialBefore.flow.dependencies, ...partial.snapshot.flow.dependencies],
  };
  expect(restrict(partial.snapshot.flow, known)).toEqual(restrict(full.snapshot.flow, known));
}

/** PROPERTY_RUNS overrides the number of scenarios, e.g. for a deep search. Read without Node's types: the domain stays pure. */
const propertyRuns = (fallback: number) =>
  Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.PROPERTY_RUNS ?? fallback);

describe("neighbourhood", () => {
  test("a command decides the same on its neighbourhood as on the whole Snapshot", () => {
    fc.assert(
      fc.property(snapshot, command, fc.constantFrom("sam", "sam", "bob", "bob", ...MEMBERS), (whole, c, actor) => {
        const partial = neighbourhood(whole, c);
        expectSameOutcome(execute(whole, actor, c, at), execute(partial, actor, c, at), partial);
      }),
      { numRuns: propertyRuns(3000) },
    );
    // Thousands of scenarios: allow for a busy machine, e.g. when the server's Postgres tests run alongside.
  }, 120_000);

  test("moving a Work Item does not load unrelated Boards' Work Items", () => {
    const whole = [
      { kind: "addWorkItem", workItemId: "w0", columnId: "b-L3-todo", parentId: null, title: "t" },
      { kind: "addWorkItem", workItemId: "w1", columnId: "a1-L3-todo", parentId: null, title: "t" },
    ].reduce((s, c) => {
      const r = execute(s, "sam", c as Command, at);
      return r.ok ? r.snapshot : s;
    }, base);
    const partial = neighbourhood(whole, { kind: "moveWorkItem", workItemId: "w0", columnId: "b-L3-doing" });
    expect(partial.flow.workItems.map((w) => w.id)).toEqual(["w0"]);
  });

  test("changing Grants loads no Work Items at all", () => {
    const whole = execute(base, "sam", { kind: "addWorkItem", workItemId: "w0", columnId: "b-L3-todo", parentId: null, title: "t" }, at);
    if (!whole.ok) throw new Error(whole.reason);
    const partial = neighbourhood(whole.snapshot, { kind: "revoke", grantId: "g-bob" });
    expect(partial.flow.workItems).toEqual([]);
  });
});

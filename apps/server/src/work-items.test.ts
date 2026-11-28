import { afterEach, describe, expect, test } from "vitest";
import { closeEnterprises, DAY, enterprise, HOUR } from "./test/enterprise.ts";

afterEach(closeEnterprises);

const statuses = async (...responses: Promise<{ statusCode: number }>[]) => (await Promise.all(responses)).map((r) => r.statusCode);
const card = async (e: Awaited<ReturnType<typeof enterprise>>, token: string, boardId: string, id: string) =>
  (await e.api.get(token, `/v1/boards/${boardId}`)).json().columns.flatMap((c: { workItems: { id: string }[] }) => c.workItems).find((w: { id: string }) => w.id === id);

describe("Reading a Work Item", () => {
  test("with sight of its Board, everything about it", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots", "triage");
    await e.api.post(e.carl, `/v1/work-items/${story}/owners`, { memberId: e.vicId });
    await e.move(story, "m-doing");
    await e.later(5 * HOUR);
    expect((await e.api.get(e.vic, `/v1/work-items/${story}`)).json()).toEqual({
      id: story,
      title: "Book slots",
      state: "In Progress",
      level: "Story",
      visibility: "full",
      metrics: { cycleTimeMs: null, ageMs: 5 * HOUR, reopens: 0, openDependencyAgesMs: [] },
      parent: { id: "triage", title: "AI triage", state: "In Progress", level: "Initiative", visibility: "summary" },
      children: [],
      details: {
        description: "",
        boardId: "mri-board",
        boardName: "MRI",
        organizationId: "mri",
        columnId: "m-doing",
        archived: false,
        owners: [{ id: e.vicId, name: "vic" }],
        waitingOn: [],
        neededBy: [],
      },
    });
  });

  test("a child seen only through its parent shows as a summary, without details", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots", "triage");
    const seen = (await e.api.get(e.pat, `/v1/work-items/${story}`)).json();
    expect([seen.visibility, seen.title, seen.details, seen.parent.visibility]).toEqual(["summary", "Book slots", null, "full"]);
  });

  test("a parent seen only through one child does not reveal its other children", async () => {
    const e = await enterprise();
    const mine = await e.add("mri-board", "m-todo", "MRI story", "triage");
    await e.add("ct-board", "c-todo", "CT story", "triage");
    const parent = (await e.api.get(e.vic, "/v1/work-items/triage")).json();
    expect([parent.visibility, parent.children.map((c: { id: string }) => c.id)]).toEqual(["summary", [mine]]);
  });

  test("a Work Item the Member cannot see at all does not exist for them, and reading needs a Session", async () => {
    const e = await enterprise();
    expect(
      await statuses(
        e.api.get(e.vic, "/v1/work-items/triage"),
        e.api.get(e.vic, "/v1/work-items/nothing"),
        e.api.get(e.vic, "/v1/work-items/triage/tree"),
        e.api.get(e.vic, "/v1/work-items/triage/metrics"),
        e.api.get(e.vic, "/v1/work-items/triage/history"),
        e.app.inject({ method: "GET", url: "/v1/work-items/triage" }),
      ),
    ).toEqual([404, 404, 404, 404, 404, 401]);
  });

  test("the tree drills down through every Level the Member may see", async () => {
    const e = await enterprise();
    const mri = await e.add("mri-board", "m-todo", "MRI story", "triage");
    const ct = await e.add("ct-board", "c-todo", "CT story", "triage");
    await e.move(mri, "m-doing");
    await e.later(2 * HOUR);
    const strip = (n: { id: string; state: string; visibility: string; ageMs: number | null; children: never[] }): unknown => [
      n.id,
      n.state,
      n.visibility,
      n.ageMs,
      n.children.map(strip),
    ];
    const [forPat, forVic] = [(await e.api.get(e.pat, "/v1/work-items/triage/tree")).json(), (await e.api.get(e.vic, "/v1/work-items/triage/tree")).json()];
    expect([strip(forPat), strip(forVic)]).toEqual([
      ["triage", "In Progress", "full", 2 * HOUR, [[ct, "Not Started", "summary", null, []], [mri, "In Progress", "summary", 2 * HOUR, []]]],
      ["triage", "In Progress", "summary", 2 * HOUR, [[mri, "In Progress", "full", 2 * HOUR, []]]],
    ]);
  });

  test("History lists every change to it, oldest first, naming who made it", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    await e.move(story, "m-doing");
    await e.api.patch(e.carl, `/v1/work-items/${story}`, { title: "Book MRI slots" });
    const history = (await e.api.get(e.vic, `/v1/work-items/${story}/history`)).json();
    expect(history.map((h: { kind: string; actor: { name: string } }) => [h.kind, h.actor.name])).toEqual([
      ["workItemAdded", "carl"],
      ["workItemMoved", "carl"],
      ["workItemEdited", "carl"],
    ]);
    expect(history[2].change).toEqual({ workItemId: story, title: { from: "Book slots", to: "Book MRI slots" } });
  });

  test("History needs sight of the Board: a summary viewer is refused", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots", "triage");
    expect((await e.api.get(e.pat, `/v1/work-items/${story}/history`)).statusCode).toBe(403);
  });
});

describe("Flow metrics", () => {
  test("a Work Item reports Cycle Time once Done, and its Reopens", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots", "triage");
    await e.move(story, "m-doing");
    await e.later(3 * DAY);
    await e.move(story, "m-done");
    await e.move(story, "m-doing");
    await e.later(DAY);
    await e.move(story, "m-done");
    // Pat sees the Story only as a summary, and summaries carry flow metrics.
    expect((await e.api.get(e.pat, `/v1/work-items/${story}/metrics`)).json()).toEqual({
      cycleTimeMs: 4 * DAY,
      ageMs: null,
      reopens: 1,
      openDependencyAgesMs: [],
    });
  });

  test("a Board reports Throughput, Cycle Times, WIP and Breaches for a period", async () => {
    const e = await enterprise();
    const start = e.clock.now;
    await e.run({ kind: "setWipLimit", boardId: "mri-board", columnId: "m-doing", limit: 1 });
    const [a, b, c] = [await e.add("mri-board", "m-todo", "A"), await e.add("mri-board", "m-todo", "B"), await e.add("mri-board", "m-todo", "C")];
    await e.move(a!, "m-doing");
    await e.move(b!, "m-doing");
    await e.later(2 * DAY);
    await e.move(a!, "m-done");
    await e.later(40 * DAY);
    await e.move(c!, "m-doing");
    await e.later(HOUR);
    const period = `from=${start.toISOString()}&to=${new Date(start.getTime() + 7 * DAY).toISOString()}`;
    const [week, last30] = [
      (await e.api.get(e.vic, `/v1/boards/mri-board/metrics?${period}`)).json(),
      (await e.api.get(e.vic, "/v1/boards/mri-board/metrics")).json(),
    ];
    expect([week.throughput, week.cycleTimesMs, week.wip, week.breaches]).toEqual([1, [2 * DAY], 1, 1]);
    // The default period is the last 30 days: nothing finished in it, C joined B in progress and breached again.
    expect([last30.throughput, last30.wip, last30.breaches, last30.to]).toEqual([0, 2, 1, e.clock.now.toISOString()]);
  });

  test("a Work Item handed over still counts where it finished", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    await e.move(story, "m-doing");
    await e.later(DAY);
    await e.move(story, "m-done");
    await e.api.post(e.carl, `/v1/work-items/${story}/hand-over`, { boardId: "ct-board" });
    await e.later(HOUR);
    const throughput = async (board: string) => (await e.api.get(e.carl, `/v1/boards/${board}/metrics`)).json().throughput;
    expect([await throughput("mri-board"), await throughput("ct-board")]).toEqual([1, 0]);
  });

  test("a Board's metrics need sight of the Board and a period that runs forwards", async () => {
    const e = await enterprise();
    expect(
      await statuses(
        e.api.get(e.vic, "/v1/boards/ct-board/metrics"),
        e.api.get(e.vic, "/v1/boards/mri-board/metrics?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z"),
        e.api.get(e.vic, "/v1/boards/mri-board/metrics?from=yesterday"),
      ),
    ).toEqual([404, 422, 400]);
  });
});

describe("Owners, parents, archiving and hand-over", () => {
  test("Owners are added and removed, and show on the card by name", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    await e.api.post(e.carl, `/v1/work-items/${story}/owners`, { memberId: e.vicId });
    await e.api.post(e.carl, `/v1/work-items/${story}/owners`, { memberId: e.carlId });
    const both = (await card(e, e.vic, "mri-board", story)).owners;
    const removed = await e.api.delete(e.carl, `/v1/work-items/${story}/owners/${e.vicId}`);
    expect([both, removed.statusCode, (await card(e, e.vic, "mri-board", story)).owners]).toEqual([
      [{ id: e.vicId, name: "vic" }, { id: e.carlId, name: "carl" }],
      204,
      [{ id: e.carlId, name: "carl" }],
    ]);
  });

  test("a Viewer cannot change Owners", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    expect((await e.api.post(e.vic, `/v1/work-items/${story}/owners`, { memberId: e.vicId })).statusCode).toBe(403);
  });

  test("a Work Item is given a parent, and loses it again", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    const parent = async () => (await card(e, e.carl, "mri-board", story)).parent?.id ?? null;
    const given = await e.api.put(e.carl, `/v1/work-items/${story}/parent`, { parentId: "triage" });
    const withParent = await parent();
    await e.api.put(e.carl, `/v1/work-items/${story}/parent`, { parentId: null });
    expect([given.statusCode, withParent, await parent()]).toEqual([204, "triage", null]);
  });

  test("a parent must be at the next Level up", async () => {
    const e = await enterprise();
    const [a, b] = [await e.add("mri-board", "m-todo", "A"), await e.add("mri-board", "m-todo", "B")];
    expect((await e.api.put(e.carl, `/v1/work-items/${a}/parent`, { parentId: b })).statusCode).toBe(422);
  });

  test("an Archived Work Item leaves its Board but keeps its History", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    const archived = await e.api.post(e.carl, `/v1/work-items/${story}/archive`);
    const detail = (await e.api.get(e.carl, `/v1/work-items/${story}`)).json();
    const kinds = (await e.api.get(e.carl, `/v1/work-items/${story}/history`)).json().map((h: { kind: string }) => h.kind);
    expect([archived.statusCode, await card(e, e.carl, "mri-board", story), detail.details.archived, kinds]).toEqual([
      204,
      undefined,
      true,
      ["workItemAdded", "workItemArchived"],
    ]);
  });

  test("a Work Item is handed over to another Board at the same Level, landing in the Column for its State", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    await e.move(story, "m-doing");
    const handed = await e.api.post(e.carl, `/v1/work-items/${story}/hand-over`, { boardId: "ct-board" });
    const detail = (await e.api.get(e.carl, `/v1/work-items/${story}`)).json();
    expect([handed.statusCode, detail.details.boardId, detail.details.columnId]).toEqual([204, "ct-board", "c-doing"]);
  });

  test("a hand-over needs Contributor on both Boards and the same Level", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    expect(
      await statuses(
        e.api.post(e.carl, `/v1/work-items/${story}/hand-over`, { boardId: "fin-board" }),
        e.api.post(e.admin, `/v1/work-items/${story}/hand-over`, { boardId: "programme" }),
      ),
    ).toEqual([403, 422]);
  });
});

describe("Dependencies", () => {
  test("a Dependency shows on both Work Items and both cards while it is open", async () => {
    const e = await enterprise();
    const [mri, ct] = [await e.add("mri-board", "m-todo", "MRI story", "triage"), await e.add("ct-board", "c-todo", "CT story")];
    const made = await e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct });
    await e.later(2 * DAY);
    const id = made.json().id as string;
    const [dependent, dependedOn] = [(await e.api.get(e.carl, `/v1/work-items/${mri}`)).json(), (await e.api.get(e.carl, `/v1/work-items/${ct}`)).json()];
    expect([made.statusCode, dependent.details.waitingOn, dependedOn.details.neededBy, dependent.metrics.openDependencyAgesMs]).toEqual([
      201,
      [{ id, open: true, workItem: { id: ct, title: "CT story", state: "Not Started", level: "Story", visibility: "full" } }],
      [{ id, open: true, workItem: { id: mri, title: "MRI story", state: "Not Started", level: "Story", visibility: "full" } }],
      [2 * DAY],
    ]);
    const cards = [await card(e, e.carl, "mri-board", mri), await card(e, e.carl, "ct-board", ct), await card(e, e.carl, "programme", "triage")];
    // It rolls up to the dependent Work Item's parent.
    expect(cards.map((c) => [c.openDependencies, c.neededBy])).toEqual([[1, 0], [0, 1], [1, 0]]);
  });

  test("it closes when the Work Item depended on is Done, and its History stays with the dependent Work Item", async () => {
    const e = await enterprise();
    const [mri, ct] = [await e.add("mri-board", "m-todo", "MRI story"), await e.add("ct-board", "c-todo", "CT story")];
    await e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct });
    await e.move(ct, "c-done");
    const dependent = (await e.api.get(e.carl, `/v1/work-items/${mri}`)).json();
    const kinds = (await e.api.get(e.carl, `/v1/work-items/${mri}/history`)).json().map((h: { kind: string }) => h.kind);
    expect([dependent.details.waitingOn[0].open, (await card(e, e.carl, "mri-board", mri)).openDependencies, kinds]).toEqual([
      false,
      0,
      ["workItemAdded", "dependencyAdded"],
    ]);
  });

  test("the far end of a Dependency is hidden from a Member who cannot see it", async () => {
    const e = await enterprise();
    const [mri, ct] = [await e.add("mri-board", "m-todo", "MRI story"), await e.add("ct-board", "c-todo", "CT story")];
    const id = (await e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct })).json().id;
    expect((await e.api.get(e.vic, `/v1/work-items/${mri}`)).json().details.waitingOn).toEqual([{ id, open: true, workItem: null }]);
  });

  test("a Board's metrics for a past period are right even after a Dependency that was closed then is removed", async () => {
    const e = await enterprise();
    const [mri, ct] = [await e.add("mri-board", "m-todo", "MRI story"), await e.add("ct-board", "c-todo", "CT story")];
    const id = (await e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct })).json().id;
    await e.later(DAY);
    await e.move(ct, "c-done");
    await e.later(DAY);
    const then = e.clock.now.toISOString();
    await e.later(DAY);
    await e.api.delete(e.carl, `/v1/dependencies/${id}`);
    await e.later(DAY);
    // At `then` the Dependency existed but was closed, because the CT story was already Done.
    const metrics = (await e.api.get(e.carl, `/v1/boards/mri-board/metrics?to=${then}`)).json();
    expect(metrics.openDependencyAgesMs).toEqual([]);
  });

  test("History names no Work Item its reader cannot see", async () => {
    const e = await enterprise();
    const [mri, ct] = [await e.add("mri-board", "m-todo", "MRI story"), await e.add("ct-board", "c-todo", "CT story")];
    await e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct });
    await e.api.put(e.carl, `/v1/work-items/${mri}/parent`, { parentId: "triage" });
    await e.api.put(e.carl, `/v1/work-items/${mri}/parent`, { parentId: null });
    const changes = async (token: string) => (await e.api.get(token, `/v1/work-items/${mri}/history`)).json().slice(1).map((h: { change: object }) => h.change);
    // Carl sees CT and Imaging; Vic sees only MRI, and the Initiative is no longer this Story's parent.
    expect([await changes(e.carl), await changes(e.vic)]).toEqual([
      [
        { dependencyId: expect.any(String), dependentId: mri, dependsOnId: ct },
        { workItemId: mri, from: null, to: "triage" },
        { workItemId: mri, from: "triage", to: null },
      ],
      [
        { dependencyId: expect.any(String), dependentId: mri, dependsOnId: null },
        { workItemId: mri, from: null, to: null },
        { workItemId: mri, from: null, to: null },
      ],
    ]);
  });

  test("a Dependency is removed", async () => {
    const e = await enterprise();
    const [mri, ct] = [await e.add("mri-board", "m-todo", "MRI story"), await e.add("ct-board", "c-todo", "CT story")];
    const id = (await e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct })).json().id;
    const removed = await e.api.delete(e.carl, `/v1/dependencies/${id}`);
    expect([removed.statusCode, (await e.api.get(e.carl, `/v1/work-items/${mri}`)).json().details.waitingOn]).toEqual([204, []]);
  });

  test("cycles, strangers' Work Items and Viewers are refused", async () => {
    const e = await enterprise();
    const [mri, ct] = [await e.add("mri-board", "m-todo", "MRI story"), await e.add("ct-board", "c-todo", "CT story")];
    const fin = (await e.api.post(e.admin, "/v1/boards/fin-board/work-items", { columnId: "f-todo", title: "Budget" })).json().id;
    await e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct });
    expect(
      await statuses(
        e.api.post(e.carl, `/v1/work-items/${ct}/dependencies`, { dependsOnId: mri }),
        e.api.post(e.carl, `/v1/work-items/${mri}/dependencies`, { dependsOnId: fin }),
        e.api.post(e.vic, `/v1/work-items/${mri}/dependencies`, { dependsOnId: ct }),
      ),
    ).toEqual([422, 403, 403]);
  });
});

describe("What a Board shows of its flow", () => {
  test("each card counts its Reopens, and the Board counts what is In Progress", async () => {
    const e = await enterprise();
    const [a, b] = [await e.add("mri-board", "m-todo", "A"), await e.add("mri-board", "m-todo", "B")];
    await e.move(a, "m-done");
    await e.move(a, "m-doing");
    await e.move(b, "m-doing");
    const view = (await e.api.get(e.vic, "/v1/boards/mri-board")).json();
    expect([view.inProgress, view.levelName, view.organizationName, (await card(e, e.vic, "mri-board", a)).reopens]).toEqual([2, "Story", "MRI", 1]);
  });
});

describe("Finding Work Items", () => {
  test("searches titles on the Boards the Member can see, optionally at one Level", async () => {
    const e = await enterprise();
    const slots = await e.add("mri-board", "m-todo", "Book MRI slots");
    await e.add("ct-board", "c-todo", "Book CT slots");
    const archived = await e.add("mri-board", "m-todo", "Book old slots");
    await e.api.post(e.carl, `/v1/work-items/${archived}/archive`);
    const found = async (token: string, query: string) =>
      (await e.api.get(token, `/v1/work-items?${query}`)).json().map((w: { id: string; title: string }) => w.title);
    expect([await found(e.vic, "search=book"), await found(e.carl, "search=BOOK"), await found(e.carl, "search=tri&levelId=initiative"), await found(e.carl, "search=tri&levelId=story")]).toEqual([
      ["Book MRI slots"],
      ["Book CT slots", "Book MRI slots"],
      ["AI triage"],
      [],
    ]);
    expect((await e.api.get(e.vic, "/v1/work-items?search=book")).json()[0]).toEqual({
      id: slots, title: "Book MRI slots", state: "Not Started", level: "Story", visibility: "full", boardName: "MRI",
    });
  });
});

import { describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import { runCommand } from "./commands/run-command.ts";
import { connectEmbedded } from "./db/embedded.ts";
import { readSnapshot } from "./db/store.ts";
import { listenForEmbeddedBoardChanges } from "./live/board-changes.ts";
import { options, prepare } from "./start.ts";

describe("The embedded database of the evaluation distribution", () => {
  test("holds an install, serves the API and announces Board changes", async () => {
    const { db, pglite } = await connectEmbedded();
    const now = () => new Date("2026-12-01T09:00:00Z");
    await prepare(db, { adminUsername: "admin", adminPassword: "admin pw" }, now);
    const changes = await listenForEmbeddedBoardChanges(pglite);
    const app = buildApp({ db, now, changes, evaluation: true });
    const { rights } = await readSnapshot(db);
    const [root, admin] = [rights.organizations[0]!.id, rights.systemAdministrators[0]!];
    const run = async (command: Parameters<typeof runCommand>[2]) => expect((await runCommand(db, admin, command, { at: now() })).ok).toBe(true);
    await run({ kind: "defineLevelScheme", levelSchemeId: "s", organizationId: root, levels: [{ id: "story", name: "Story" }] });
    await run({
      kind: "createBoard", boardId: "b", name: "Team", organizationId: root, levelId: "story",
      columns: [{ id: "todo", name: "To do", state: "Not Started" }, { id: "doing", name: "Doing", state: "In Progress" }, { id: "done", name: "Done", state: "Done" }],
    });
    const heard: (number | null)[] = [];
    changes.subscribe("b", (position) => heard.push(position));

    const token = (await app.inject({ method: "POST", url: "/v1/session", payload: { username: "admin", password: "admin pw" } })).json().token;
    const headers = { authorization: `Bearer ${token}` };
    const added = await app.inject({ method: "POST", url: "/v1/boards/b/work-items", headers, payload: { columnId: "todo", title: "First" } });
    // A transaction that queries and writes: the one connection must serve it without waiting on itself.
    const moved = await app.inject({ method: "POST", url: `/v1/work-items/${added.json().id}/move`, headers, payload: { columnId: "doing" } });
    const board = (await app.inject({ method: "GET", url: "/v1/boards/b", headers })).json();
    await expect.poll(() => heard.length).toBe(2);
    expect([added.statusCode, moved.statusCode, board.inProgress, (await app.inject({ method: "GET", url: "/v1/login-mode" })).json()]).toEqual([
      201, 204, 1, { mode: "local", evaluation: true },
    ]);
    await app.close();
    await db.destroy();
  });
});

describe("The command line", () => {
  test("takes values after a name or joined with =, and bare flags", () => {
    expect([...options(["--embedded", "--port", "9000", "--database-url=postgres://h/d?a=b", "stray", "--data-dir", "/var/kantban"])]).toEqual([
      ["embedded", ""],
      ["port", "9000"],
      ["database-url", "postgres://h/d?a=b"],
      ["data-dir", "/var/kantban"],
    ]);
  });
});

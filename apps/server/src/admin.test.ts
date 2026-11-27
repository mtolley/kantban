import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import type { Db } from "./db/connect.ts";
import { prepare } from "./start.ts";
import { freshDatabase } from "./test/database.ts";

const opened: { app: FastifyInstance; db: Db }[] = [];
afterEach(async () => {
  for (const { app, db } of opened.splice(0)) {
    await app.close();
    await db.destroy();
  }
});

type Tree = {
  id: string;
  parentId: string | null;
  name: string;
  levels: { id: string; name: string }[];
  definesLevelScheme: boolean;
  boards: { id: string; name: string; levelId: string }[];
  myGrants: { id: string; role: string; delegable: boolean }[];
}[];

/** A fresh install, and a client acting as its administrator. */
async function installed() {
  const db = await freshDatabase();
  await prepare(db, { adminUsername: "admin", adminPassword: "admin pw", enterpriseName: "St Elsewhere" }, () => new Date());
  const app = buildApp({ db });
  opened.push({ app, db });
  const client = async (username: string, password: string) => {
    const token = (await app.inject({ method: "POST", url: "/v1/session", payload: { username, password } })).json().token as string;
    const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
      app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload === undefined ? {} : { payload }) });
    const tree = async () => (await call("GET", "/v1/organizations")).json() as Tree;
    return { call, tree };
  };
  const admin = await client("admin", "admin pw");
  const root = (await admin.tree())[0]!;
  return { app, admin, root, client };
}

describe("The Organization tree", () => {
  test("a new install has one Root Organization named for the enterprise", async () => {
    const { admin } = await installed();
    expect((await admin.tree()).map((o) => [o.name, o.parentId])).toEqual([["St Elsewhere", null]]);
  });

  test("an administrator builds Organizations, renames and moves them", async () => {
    const { admin, root } = await installed();
    const medical = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "Medical" })).json().id as string;
    const mri = (await admin.call("POST", `/v1/organizations/${medical}/organizations`, { name: "MRI" })).json().id as string;
    const diagnostics = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "Diagnostics" })).json().id as string;
    const renamed = await admin.call("PATCH", `/v1/organizations/${mri}`, { name: "Magnetic Resonance" });
    const moved = await admin.call("POST", `/v1/organizations/${mri}/move`, { newParentId: diagnostics });
    const byName = Object.fromEntries((await admin.tree()).map((o) => [o.name, o.parentId]));
    expect([renamed.statusCode, moved.statusCode, byName["Magnetic Resonance"]]).toEqual([204, 204, diagnostics]);
  });
});

describe("Level Schemes", () => {
  test("an administrator defines a Level Scheme that every Organization below inherits", async () => {
    const { admin, root } = await installed();
    const defined = await admin.call("PUT", `/v1/organizations/${root.id}/level-scheme`, { levels: ["Initiative", "Story"] });
    const child = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "MRI" })).json().id as string;
    const tree = await admin.tree();
    const mri = tree.find((o) => o.id === child)!;
    expect([defined.statusCode, mri.levels.map((l) => l.name), mri.definesLevelScheme, tree[0]!.definesLevelScheme]).toEqual([
      201,
      ["Initiative", "Story"],
      false,
      true,
    ]);
  });

  test("Levels can be renamed, and added at the top or the bottom", async () => {
    const { admin, root } = await installed();
    await admin.call("PUT", `/v1/organizations/${root.id}/level-scheme`, { levels: ["Initiative", "Story"] });
    const story = (await admin.tree())[0]!.levels[1]!;
    await admin.call("PATCH", `/v1/levels/${story.id}`, { name: "Feature" });
    await admin.call("POST", `/v1/organizations/${root.id}/levels`, { name: "Portfolio", position: "top" });
    await admin.call("POST", `/v1/organizations/${root.id}/levels`, { name: "Task", position: "bottom" });
    expect((await admin.tree())[0]!.levels.map((l) => l.name)).toEqual(["Portfolio", "Initiative", "Feature", "Task"]);
  });

  test("a second Level Scheme on the same branch is refused as invalid", async () => {
    const { admin, root } = await installed();
    await admin.call("PUT", `/v1/organizations/${root.id}/level-scheme`, { levels: ["Initiative"] });
    const child = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "MRI" })).json().id as string;
    expect((await admin.call("PUT", `/v1/organizations/${child}/level-scheme`, { levels: ["Epic"] })).statusCode).toBe(422);
  });
});

describe("Boards and their Columns", () => {
  async function withBoard() {
    const setup = await installed();
    const { admin, root } = setup;
    await admin.call("PUT", `/v1/organizations/${root.id}/level-scheme`, { levels: ["Story"] });
    const levelId = (await admin.tree())[0]!.levels[0]!.id;
    const created = await admin.call("POST", `/v1/organizations/${root.id}/boards`, {
      name: "Stories",
      levelId,
      columns: [
        { name: "To do", state: "Not Started" },
        { name: "Doing", state: "In Progress" },
        { name: "Done", state: "Done" },
      ],
    });
    const boardId = created.json().id as string;
    const columns = async () => (await admin.call("GET", `/v1/boards/${boardId}`)).json().columns as { id: string; name: string; state: string; wipLimit: number | null }[];
    return { ...setup, created, boardId, columns };
  }

  test("an administrator creates a Board, which appears in the tree", async () => {
    const { admin, created, boardId } = await withBoard();
    expect([created.statusCode, (await admin.tree())[0]!.boards.map((b) => [b.id, b.name])]).toEqual([201, [[boardId, "Stories"]]]);
  });

  test("Columns can be added, renamed, remapped, reordered and removed", async () => {
    const { admin, boardId, columns } = await withBoard();
    const review = (await admin.call("POST", `/v1/boards/${boardId}/columns`, { name: "Review", state: "In Progress", position: 2 })).json().id as string;
    await admin.call("PATCH", `/v1/columns/${review}`, { name: "Peer review" });
    const [todo, doing, , done] = (await columns()).map((c) => c.id);
    await admin.call("POST", `/v1/columns/${review}/remap`, { state: "Done" });
    await admin.call("PUT", `/v1/boards/${boardId}/column-order`, { columnIds: [todo, doing, done, review] });
    const before = (await columns()).map((c) => `${c.name}:${c.state}`);
    const removed = await admin.call("DELETE", `/v1/columns/${review}?destinationColumnId=${done}`);
    expect([before, removed.statusCode, (await columns()).map((c) => c.name)]).toEqual([
      ["To do:Not Started", "Doing:In Progress", "Done:Done", "Peer review:Done"],
      204,
      ["To do", "Doing", "Done"],
    ]);
  });

  test("WIP Limits can be set and removed for a Board and its Columns", async () => {
    const { admin, boardId, columns } = await withBoard();
    const doing = (await columns())[1]!.id;
    await admin.call("PUT", `/v1/boards/${boardId}/wip-limit`, { limit: 5 });
    await admin.call("PUT", `/v1/columns/${doing}/wip-limit`, { limit: 2 });
    const set = [(await admin.call("GET", `/v1/boards/${boardId}`)).json().wipLimit, (await columns())[1]!.wipLimit];
    await admin.call("PUT", `/v1/columns/${doing}/wip-limit`, { limit: null });
    expect([set, (await columns())[1]!.wipLimit]).toEqual([[5, 2], null]);
  });
});

describe("Grants, and who sees what", () => {
  test("a Grant lets its holder see that part of the tree, with their own Grants on it", async () => {
    const { admin, root, client } = await installed();
    const medical = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "Medical" })).json().id as string;
    const mri = (await admin.call("POST", `/v1/organizations/${medical}/organizations`, { name: "MRI" })).json().id as string;
    await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "Finance" });
    const ed = (await admin.call("POST", `/v1/organizations/${mri}/local-accounts`, { username: "ed", password: "ed pw", role: "Viewer", delegable: false })).json().memberId as string;
    const granted = await admin.call("POST", `/v1/organizations/${medical}/grants`, { memberId: ed, role: "Contributor", delegable: false });
    const edView = await (await client("ed", "ed pw")).tree();
    expect([
      granted.statusCode,
      edView.map((o) => o.name).sort(),
      edView.find((o) => o.name === "Medical")!.myGrants.map((g) => g.role),
    ]).toEqual([201, ["MRI", "Medical"], ["Contributor"]]);
  });

  test("a revoked Grant stops covering its Organization", async () => {
    const { admin, root, client } = await installed();
    const mri = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "MRI" })).json().id as string;
    const finance = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "Finance" })).json().id as string;
    const ed = (await admin.call("POST", `/v1/organizations/${mri}/local-accounts`, { username: "ed", password: "ed pw", role: "Viewer", delegable: false })).json().memberId as string;
    const grantId = (await admin.call("POST", `/v1/organizations/${finance}/grants`, { memberId: ed, role: "Viewer", delegable: false })).json().id as string;
    const revoked = await admin.call("DELETE", `/v1/grants/${grantId}`);
    expect([revoked.statusCode, (await (await client("ed", "ed pw")).tree()).map((o) => o.name)]).toEqual([204, ["MRI"]]);
  });

  test("nobody can grant beyond their own reach", async () => {
    const { admin, root, client } = await installed();
    const mri = (await admin.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "MRI" })).json().id as string;
    const ed = (await admin.call("POST", `/v1/organizations/${mri}/local-accounts`, { username: "ed", password: "ed pw", role: "Contributor", delegable: true })).json().memberId as string;
    const asEd = await client("ed", "ed pw");
    expect([
      (await asEd.call("POST", `/v1/organizations/${mri}/grants`, { memberId: ed, role: "Organization Administrator", delegable: false })).statusCode,
      (await asEd.call("POST", `/v1/organizations/${root.id}/organizations`, { name: "Rogue" })).statusCode,
    ]).toEqual([403, 403]);
  });
});

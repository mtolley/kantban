import { afterEach, describe, expect, test } from "vitest";
import { purgeIdempotencyKeys } from "./commands/run-command.ts";
import { closeEnterprises, DAY, enterprise, HOUR } from "./test/enterprise.ts";

afterEach(closeEnterprises);

type Listed = { id: string; name: string; systemAdministrator: boolean; grants: { organizationId: string; role: string }[] };

describe("The member directory", () => {
  test("lists the Members holding Grants where you can see, with those Grants", async () => {
    const e = await enterprise();
    const listed: Listed[] = (await e.api.get(e.vic, "/v1/members")).json();
    // Vic sees MRI: Carl's Grants on CT and Imaging, and Pat, are out of sight.
    expect(listed.map((m) => [m.name, m.grants.map((g) => `${g.role} on ${g.organizationId}`)])).toEqual([
      ["carl", ["Contributor on mri"]],
      ["vic", ["Viewer on mri"]],
    ]);
  });

  test("shows a System Administrator everyone, System Administrators included", async () => {
    const e = await enterprise();
    const listed: Listed[] = (await e.api.get(e.admin, "/v1/members")).json();
    expect(listed.map((m) => [m.name, m.systemAdministrator, m.grants.length])).toEqual([
      ["admin", true, 0],
      ["carl", false, 3],
      ["pat", false, 1],
      ["vic", false, 1],
    ]);
  });

  test("needs a Session", async () => {
    const e = await enterprise();
    expect((await e.app.inject({ method: "GET", url: "/v1/members" })).statusCode).toBe(401);
  });
});

describe("Offboarding a Member", () => {
  test("a System Administrator offboards a Member: Grants revoked, Ownership of unfinished work removed, Sessions ended", async () => {
    const e = await enterprise();
    const story = await e.add("mri-board", "m-todo", "Book slots");
    await e.api.post(e.carl, `/v1/work-items/${story}/owners`, { memberId: e.vicId });
    const offboarded = await e.api.post(e.admin, `/v1/members/${e.vicId}/offboard`, { reason: "Left the company" });
    const listed: Listed[] = (await e.api.get(e.admin, "/v1/members")).json();
    const detail = (await e.api.get(e.carl, `/v1/work-items/${story}`)).json();
    expect([
      offboarded.statusCode,
      listed.find((m) => m.id === e.vicId)?.grants,
      detail.details.owners,
      (await e.api.get(e.vic, "/v1/session")).statusCode,
    ]).toEqual([204, [], [], 401]);
  });

  test("only a System Administrator may", async () => {
    const e = await enterprise();
    expect((await e.api.post(e.carl, `/v1/members/${e.vicId}/offboard`, {})).statusCode).toBe(403);
  });
});

describe("Idempotency keys", () => {
  const once = { "idempotency-key": "k1" };
  const titles = async (e: Awaited<ReturnType<typeof enterprise>>) =>
    (await e.api.get(e.carl, "/v1/boards/mri-board")).json().columns[0].workItems.map((w: { title: string }) => w.title);

  test("are honoured for 24 hours and no longer", async () => {
    const e = await enterprise();
    const send = () => e.api.post(e.carl, "/v1/boards/mri-board/work-items", { columnId: "m-todo", title: "Once" }, once);
    await send();
    await e.later(23 * HOUR);
    await send();
    const within = await titles(e);
    await e.later(2 * HOUR);
    await send();
    expect([within, await titles(e)]).toEqual([["Once"], ["Once", "Once"]]);
  });

  test("are deleted once a day old", async () => {
    const e = await enterprise();
    await e.api.post(e.carl, "/v1/boards/mri-board/work-items", { columnId: "m-todo", title: "Old" }, once);
    await e.later(DAY + HOUR);
    await e.api.post(e.carl, "/v1/boards/mri-board/work-items", { columnId: "m-todo", title: "New" }, { "idempotency-key": "k2" });
    await purgeIdempotencyKeys(e.db, e.clock.now);
    expect((await e.db.selectFrom("idempotency_keys").select("key").execute()).map((k) => k.key)).toEqual(["k2"]);
  });
});

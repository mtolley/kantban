import { afterEach, describe, expect, test } from "vitest";
import { as, closeEnterprises, DAY, enterprise } from "./test/enterprise.ts";

afterEach(closeEnterprises);

type E = Awaited<ReturnType<typeof enterprise>>;
const create = (e: E, token: string, payload: object = { name: "CI" }) => e.api.post(token, "/v1/personal-access-tokens", payload);
const whoAmI = (e: E, token: string) => e.app.inject({ method: "GET", url: "/v1/session", headers: as(token) });

describe("Personal Access Tokens", () => {
  test("a Member creates one and an integration acts as them with it", async () => {
    const e = await enterprise();
    const created = await create(e, e.carl);
    const { token, id, name, expiresAt } = created.json();
    const added = await e.api.post(token, "/v1/boards/mri-board/work-items", { columnId: "m-todo", title: "From CI" });
    const actor = (await e.api.get(e.carl, `/v1/work-items/${added.json().id}/history`)).json()[0].actor;
    expect([created.statusCode, typeof id, name, expiresAt, added.statusCode, actor.name]).toEqual([
      201,
      "string",
      "CI",
      new Date(e.clock.now.getTime() + 90 * DAY).toISOString(),
      201,
      "carl",
    ]);
  });

  test("the token is shown once: listing shows its name and dates, never the secret", async () => {
    const e = await enterprise();
    const { id, token } = (await create(e, e.carl)).json();
    await e.api.get(token, "/v1/session");
    const listed = (await e.api.get(e.carl, "/v1/personal-access-tokens")).json();
    expect([listed, JSON.stringify(listed).includes(token)]).toEqual([
      [{ id, name: "CI", createdAt: e.clock.now.toISOString(), lastUsedAt: e.clock.now.toISOString(), expiresAt: new Date(e.clock.now.getTime() + 90 * DAY).toISOString() }],
      false,
    ]);
    expect((await e.api.get(e.vic, "/v1/personal-access-tokens")).json()).toEqual([]);
  });

  test("it works however long it sits unused, until it expires", async () => {
    const e = await enterprise();
    const { token } = (await create(e, e.carl, { name: "Short", expiresInDays: 30 })).json();
    // Only the clock moves: nothing keeps the token alive.
    e.clock.now = new Date(e.clock.now.getTime() + 29 * DAY);
    const before = (await whoAmI(e, token)).statusCode;
    e.clock.now = new Date(e.clock.now.getTime() + 2 * DAY);
    expect([before, (await whoAmI(e, token)).statusCode]).toEqual([200, 401]);
  });

  test("it must expire within a year", async () => {
    const e = await enterprise();
    const statuses = [];
    for (const expiresInDays of [365, 366, 0]) statuses.push((await create(e, e.carl, { name: "x", expiresInDays })).statusCode);
    expect(statuses).toEqual([201, 400, 400]);
  });

  test("its Member revokes it; another Member cannot; a System Administrator can", async () => {
    const e = await enterprise();
    const first = (await create(e, e.carl)).json();
    const second = (await create(e, e.carl, { name: "Other" })).json();
    const byStranger = await e.api.delete(e.vic, `/v1/personal-access-tokens/${first.id}`);
    const byOwner = await e.api.delete(e.carl, `/v1/personal-access-tokens/${first.id}`);
    const byAdmin = await e.api.delete(e.admin, `/v1/personal-access-tokens/${second.id}`);
    expect([byStranger.statusCode, byOwner.statusCode, byAdmin.statusCode, (await whoAmI(e, first.token)).statusCode, (await whoAmI(e, second.token)).statusCode]).toEqual([
      404, 204, 204, 401, 401,
    ]);
  });

  test("a System Administrator can list a Member's tokens; nobody else can", async () => {
    const e = await enterprise();
    const { id } = (await create(e, e.carl)).json();
    const byAdmin = await e.api.get(e.admin, `/v1/personal-access-tokens?memberId=${e.carlId}`);
    const byVic = await e.api.get(e.vic, `/v1/personal-access-tokens?memberId=${e.carlId}`);
    expect([byAdmin.json().map((t: { id: string }) => t.id), byVic.statusCode]).toEqual([[id], 403]);
  });

  test("a token cannot manage tokens: that takes a Session", async () => {
    const e = await enterprise();
    const { token, id } = (await create(e, e.carl)).json();
    expect([
      (await create(e, token)).statusCode,
      (await e.api.delete(token, `/v1/personal-access-tokens/${id}`)).statusCode,
      (await e.api.put(token, "/v1/session/password", { currentPassword: "carl pw", newPassword: "x" })).statusCode,
    ]).toEqual([403, 403, 403]);
    // And nothing happened behind the refusals: still one token, still working, and the old password still right.
    const listed = (await e.api.get(e.carl, "/v1/personal-access-tokens")).json();
    const signIn = await e.app.inject({ method: "POST", url: "/v1/session", payload: { username: "carl", password: "carl pw" } });
    expect([listed.map((t: { id: string }) => t.id), (await whoAmI(e, token)).statusCode, signIn.statusCode]).toEqual([[id], 200, 201]);
  });

  test("a token cannot reset anyone's password, its own Member's included", async () => {
    const e = await enterprise();
    const admin = (await create(e, e.admin)).json().token;
    const statuses = [];
    for (const memberId of [e.adminId, e.carlId]) statuses.push((await e.api.post(admin, `/v1/members/${memberId}/password-reset`, { password: "taken over" })).statusCode);
    const takenOver = await e.app.inject({ method: "POST", url: "/v1/session", payload: { username: "carl", password: "taken over" } });
    expect([statuses, takenOver.statusCode]).toEqual([[403, 403], 401]);
  });

  test("creating and revoking are recorded in History", async () => {
    const e = await enterprise();
    const { id } = (await create(e, e.carl)).json();
    await e.api.delete(e.admin, `/v1/personal-access-tokens/${id}`);
    const recorded = await e.db.selectFrom("history").select(["actor", "kind", "payload"]).where("kind", "like", "personalAccessToken%").orderBy("id").execute();
    expect(recorded.map((h) => [h.kind, h.actor, (h.payload as { tokenId: string; memberId: string }).tokenId, (h.payload as { memberId: string }).memberId])).toEqual([
      ["personalAccessTokenCreated", e.carlId, id, e.carlId],
      ["personalAccessTokenRevoked", e.adminId, id, e.carlId],
    ]);
  });

  test("changing your password keeps your tokens; a reset, disabling or offboarding ends them", async () => {
    const e = await enterprise();
    const carl = (await create(e, e.carl)).json().token;
    const vic = (await create(e, e.vic)).json().token;
    const pat = (await create(e, e.pat)).json().token;
    await e.api.put(e.carl, "/v1/session/password", { currentPassword: "carl pw", newPassword: "new pw" });
    const afterChange = (await whoAmI(e, carl)).statusCode;
    await e.api.post(e.admin, `/v1/members/${e.carlId}/password-reset`, { password: "reset pw" });
    await e.api.post(e.admin, `/v1/members/${e.vicId}/disable`);
    await e.api.post(e.admin, `/v1/members/${e.patId}/offboard`, {});
    expect([afterChange, (await whoAmI(e, carl)).statusCode, (await whoAmI(e, vic)).statusCode, (await whoAmI(e, pat)).statusCode]).toEqual([200, 401, 401, 401]);
  });
});

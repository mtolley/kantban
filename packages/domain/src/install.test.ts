import { describe, expect, test } from "vitest";
import { SYSTEM, install, permits } from "./index.ts";

describe("Installing kantban", () => {
  const at = new Date("2026-12-01T09:00:00Z");
  const installed = install({ rootOrganizationId: "root", administrator: { memberId: "m-admin", username: "admin" } }, at);

  test("a new install has a Root Organization and one System Administrator with a Local Account", () => {
    expect([
      installed.snapshot.rights.organizations,
      installed.snapshot.rights.accounts,
      permits(installed.snapshot.rights, "m-admin", { kind: "manageBoards", organizationId: "root" }),
    ]).toEqual([[{ id: "root", parentId: null, name: "Enterprise" }], [{ memberId: "m-admin", username: "admin", disabled: false }], { allowed: true }]);
  });

  test("the first administrator's username follows the same rule as every other", () => {
    expect(() => install({ rootOrganizationId: "root", administrator: { memberId: "m-admin", username: "Jane Doe" } }, at)).toThrow(/username/);
  });

  test("installing is recorded in History as done by kantban itself", () => {
    expect(installed.history).toEqual([
      { at, actor: SYSTEM, kind: "installed", rootOrganizationId: "root", administratorId: "m-admin", username: "admin" },
    ]);
  });
});

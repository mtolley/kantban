import type { Snapshot } from "@kantban/domain";

const byId = <T extends { id: string }>(xs: T[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** The Snapshot in the order the database stores and reads it: everything by id, Columns by position. */
export function canonical(snapshot: Snapshot): Snapshot {
  const { rights, flow } = snapshot;
  return {
    rights: {
      organizations: byId(rights.organizations),
      grants: byId(rights.grants),
      systemAdministrators: [...rights.systemAdministrators].sort(),
      accounts: [...rights.accounts].sort((a, b) => (a.memberId < b.memberId ? -1 : 1)),
    },
    flow: {
      levelSchemes: byId(flow.levelSchemes),
      boards: byId(flow.boards),
      workItems: byId(flow.workItems),
      dependencies: byId(flow.dependencies),
    },
  };
}

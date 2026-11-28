/** The kantban API as the web app uses it. Shapes mirror the server's Zod schemas (see /v1/openapi.json). */

export type State = "Not Started" | "In Progress" | "Done";
export type Role = "Viewer" | "Contributor" | "Board Manager" | "Organization Administrator";
export const ROLES: Role[] = ["Viewer", "Contributor", "Board Manager", "Organization Administrator"];
export type Named = { id: string; name: string };

export type Session = { memberId: string; name: string; username: string | null; systemAdministrator: boolean; loginMethod: "local" | "oidc" };
export type Organization = {
  id: string;
  parentId: string | null;
  name: string;
  levels: Named[];
  definesLevelScheme: boolean;
  boards: { id: string; name: string; levelId: string }[];
  myGrants: { id: string; role: Role; delegable: boolean }[];
};
export type Card = {
  id: string;
  title: string;
  description: string;
  state: State;
  owners: Named[];
  ageMs: number | null;
  reopens: number;
  openDependencies: number;
  neededBy: number;
  parent: { id: string; title: string; state: State } | null;
};
export type Column = { id: string; name: string; state: State; wipLimit: number | null; workItems: Card[] };
export type Board = {
  id: string;
  name: string;
  organizationId: string;
  organizationName: string;
  levelId: string;
  levelName: string;
  wipLimit: number | null;
  inProgress: number;
  columns: Column[];
};
export type Summary = { id: string; title: string; state: State; level: string; visibility: "full" | "summary" };
export type Metrics = { cycleTimeMs: number | null; ageMs: number | null; reopens: number; openDependencyAgesMs: number[] };
export type Linked = { id: string; open: boolean; workItem: Summary | null };
export type WorkItem = Summary & {
  metrics: Metrics;
  parent: Summary | null;
  children: Summary[];
  details: {
    description: string;
    boardId: string;
    boardName: string;
    organizationId: string;
    columnId: string;
    archived: boolean;
    owners: Named[];
    waitingOn: Linked[];
    neededBy: Linked[];
  } | null;
};
export type TreeNode = Summary & { ageMs: number | null; cycleTimeMs: number | null; openDependencies: number; children: TreeNode[] };
export type HistoryEntry = { position: number; at: string; actor: Named; kind: string; change: Record<string, unknown> };
export type BoardMetrics = { from: string; to: string; throughput: number; wip: number; breaches: number; openDependencyAgesMs: number[]; cycleTimesMs: number[] };
export type Member = { id: string; name: string; username: string | null; systemAdministrator: boolean; disabled: boolean | null; grants: { id: string; organizationId: string; role: Role; delegable: boolean }[] };
export type PersonalAccessToken = { id: string; name: string; createdAt: string; lastUsedAt: string; expiresAt: string };
export type Install = { loginMode: "local" | "oidc"; identityProvider: { issuer: string; clientId: string; redirectUri: string; scopes: string } | null };

/** An answer other than success: `message` is the server's own explanation, written to be shown. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TOKEN_KEY = "kantban.token";
// Kept per tab and never in a cookie, so no other site can act with it (ADR 0008).
let token: string | null = sessionStorage.getItem(TOKEN_KEY);
let onSignedOut: () => void = () => {};

export const currentToken = () => token;
export function setToken(next: string | null): void {
  token = next;
  if (next === null) sessionStorage.removeItem(TOKEN_KEY);
  else sessionStorage.setItem(TOKEN_KEY, next);
}
/** Called when the server no longer accepts the token: the Session has ended. */
export function whenSignedOut(handler: () => void): void {
  onSignedOut = handler;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/v1${path}`, {
      method,
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "kantban cannot be reached. Check your connection and try again.");
  }
  if (response.status === 204) return undefined as T;
  const answer = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  if (response.ok) return answer as T;
  if (response.status === 401 && token !== null && !path.startsWith("/session")) {
    setToken(null);
    onSignedOut();
  }
  throw new ApiError(response.status, answer.error ?? answer.message ?? `Something went wrong (${response.status}).`);
}

const get = <T>(path: string) => request<T>("GET", path);
const post = <T = void>(path: string, body: unknown = {}) => request<T>("POST", path, body);
const put = <T = void>(path: string, body: unknown) => request<T>("PUT", path, body);
const patch = <T = void>(path: string, body: unknown) => request<T>("PATCH", path, body);
const del = (path: string) => request<void>("DELETE", path);
const id = encodeURIComponent;

export const api = {
  loginMode: () => get<{ mode: "local" | "oidc"; evaluation: boolean }>("/login-mode"),
  signIn: (username: string, password: string) => post<{ token: string }>("/session", { username, password }),
  startOidc: () => post<{ authorizationUrl: string; state: string }>("/session/oidc/start"),
  finishOidc: (code: string, state: string) => post<{ token: string }>("/session/oidc", { code, state }),
  session: () => get<Session>("/session"),
  signOut: () => del("/session"),
  changePassword: (currentPassword: string, newPassword: string) => put("/session/password", { currentPassword, newPassword }),

  organizations: () => get<Organization[]>("/organizations"),
  createOrganization: (parentId: string, name: string) => post<{ id: string }>(`/organizations/${id(parentId)}/organizations`, { name }),
  renameOrganization: (organizationId: string, name: string) => patch(`/organizations/${id(organizationId)}`, { name }),
  moveOrganization: (organizationId: string, newParentId: string) => post(`/organizations/${id(organizationId)}/move`, { newParentId }),
  defineLevelScheme: (organizationId: string, levels: string[]) => put(`/organizations/${id(organizationId)}/level-scheme`, { levels }),
  renameLevel: (levelId: string, name: string) => patch(`/levels/${id(levelId)}`, { name }),
  addLevel: (organizationId: string, name: string, at: "top" | "bottom") => post(`/organizations/${id(organizationId)}/levels`, { name, position: at }),
  createBoard: (organizationId: string, name: string, levelId: string, columns: { name: string; state: State }[]) =>
    post<{ id: string }>(`/organizations/${id(organizationId)}/boards`, { name, levelId, columns }),

  members: () => get<Member[]>("/members"),
  grant: (organizationId: string, who: { memberId: string } | { email: string }, role: Role, delegable: boolean) =>
    post(`/organizations/${id(organizationId)}/grants`, { ...who, role, delegable }),
  revoke: (grantId: string) => del(`/grants/${id(grantId)}`),
  createLocalAccount: (organizationId: string, username: string, password: string, role: Role, delegable: boolean) =>
    post(`/organizations/${id(organizationId)}/local-accounts`, { username, password, role, delegable }),
  resetPassword: (memberId: string, password: string) => post(`/members/${id(memberId)}/password-reset`, { password }),
  disable: (memberId: string) => post(`/members/${id(memberId)}/disable`),
  offboard: (memberId: string, reason: string) => post(`/members/${id(memberId)}/offboard`, reason === "" ? {} : { reason }),

  board: (boardId: string) => get<Board>(`/boards/${id(boardId)}`),
  boardMetrics: (boardId: string) => get<BoardMetrics>(`/boards/${id(boardId)}/metrics`),
  addWorkItem: (boardId: string, columnId: string, title: string) => post<{ id: string }>(`/boards/${id(boardId)}/work-items`, { columnId, title }),
  addColumn: (boardId: string, name: string, state: State, position: number) => post(`/boards/${id(boardId)}/columns`, { name, state, position }),
  renameColumn: (columnId: string, name: string) => patch(`/columns/${id(columnId)}`, { name }),
  remapColumn: (columnId: string, state: State) => post(`/columns/${id(columnId)}/remap`, { state }),
  removeColumn: (columnId: string, destinationColumnId: string) => del(`/columns/${id(columnId)}?destinationColumnId=${id(destinationColumnId)}`),
  reorderColumns: (boardId: string, columnIds: string[]) => put(`/boards/${id(boardId)}/column-order`, { columnIds }),
  setBoardWipLimit: (boardId: string, limit: number | null) => put(`/boards/${id(boardId)}/wip-limit`, { limit }),
  setColumnWipLimit: (columnId: string, limit: number | null) => put(`/columns/${id(columnId)}/wip-limit`, { limit }),

  workItem: (workItemId: string) => get<WorkItem>(`/work-items/${id(workItemId)}`),
  tree: (workItemId: string) => get<TreeNode>(`/work-items/${id(workItemId)}/tree`),
  history: (workItemId: string) => get<HistoryEntry[]>(`/work-items/${id(workItemId)}/history`),
  search: (search: string, levelId?: string) =>
    get<(Summary & { boardName: string })[]>(`/work-items?search=${id(search)}${levelId === undefined ? "" : `&levelId=${id(levelId)}`}`),
  edit: (workItemId: string, changes: { title?: string; description?: string }) => patch(`/work-items/${id(workItemId)}`, changes),
  move: (workItemId: string, columnId: string, beforeWorkItemId?: string) =>
    post(`/work-items/${id(workItemId)}/move`, { columnId, ...(beforeWorkItemId === undefined ? {} : { beforeWorkItemId }) }),
  reorder: (workItemId: string, beforeWorkItemId: string | null) => post(`/work-items/${id(workItemId)}/reorder`, { beforeWorkItemId }),
  addOwner: (workItemId: string, memberId: string) => post(`/work-items/${id(workItemId)}/owners`, { memberId }),
  removeOwner: (workItemId: string, memberId: string) => del(`/work-items/${id(workItemId)}/owners/${id(memberId)}`),
  setParent: (workItemId: string, parentId: string | null) => put(`/work-items/${id(workItemId)}/parent`, { parentId }),
  archive: (workItemId: string) => post(`/work-items/${id(workItemId)}/archive`),
  handOver: (workItemId: string, boardId: string) => post(`/work-items/${id(workItemId)}/hand-over`, { boardId }),
  addDependency: (workItemId: string, dependsOnId: string) => post(`/work-items/${id(workItemId)}/dependencies`, { dependsOnId }),
  removeDependency: (dependencyId: string) => del(`/dependencies/${id(dependencyId)}`),

  tokens: () => get<PersonalAccessToken[]>("/personal-access-tokens"),
  createToken: (name: string, expiresInDays: number) => post<{ token: string }>("/personal-access-tokens", { name, expiresInDays }),
  revokeToken: (tokenId: string) => del(`/personal-access-tokens/${id(tokenId)}`),

  install: () => get<Install>("/install"),
  setIdentityProvider: (settings: { issuer: string; clientId: string; clientSecret: string; redirectUri: string }) => put("/install/identity-provider", settings),
  setLoginMode: (mode: "local" | "oidc", emails: Record<string, string>) =>
    put<{ mode: string; migrated: { username: string; email: string }[]; unmatched: string[] }>("/install/login-mode", { mode, emails }),
};

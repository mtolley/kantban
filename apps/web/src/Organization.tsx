import { useState } from "react";
import { api, ROLES, type Member, type Organization, type Role, type State } from "./api.ts";
import { useSigned } from "./App.tsx";
import { canIn } from "./rights.ts";
import { Link, navigate } from "./router.tsx";
import { Field, InlineForm, Problem, text, useAct, useLoad } from "./ui.tsx";

const DEFAULT_COLUMNS: { name: string; state: State }[] = [
  { name: "To do", state: "Not Started" },
  { name: "Doing", state: "In Progress" },
  { name: "Done", state: "Done" },
];

export function OrganizationPage({ organizationId }: { organizationId: string }) {
  const { session, organizations, reloadOrganizations } = useSigned();
  const members = useLoad(api.members, "members");
  const loginMode = useLoad(api.loginMode, "login-mode");
  const act = useAct();
  const organization = organizations.find((o) => o.id === organizationId);
  if (organization === undefined) return <div className="page-pad"><p className="note">This Organization doesn't exist, or you can't see it.</p></div>;
  const can = canIn(session, organizations, organizationId);
  const run = async (action: () => Promise<unknown>, done?: string) => {
    const ok = await act(action, done);
    if (ok) await Promise.all([reloadOrganizations(), members.reload()]);
    return ok;
  };
  const children = organizations.filter((o) => o.parentId === organizationId);
  const descendants = new Set<string>([organizationId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const o of organizations) if (o.parentId !== null && descendants.has(o.parentId) && !descendants.has(o.id)) grew = descendants.add(o.id).size > 0;
  }
  const destinations = organizations.filter((o) => !descendants.has(o.id) && o.id !== organization.parentId);

  return (
    <div className="page-pad stack-lg">
      <div className="stack">
        {can.administer ? (
          <InlineForm action="Rename" onSubmit={(form) => run(() => api.renameOrganization(organizationId, text(form, "name")), "Renamed")}>
            <Field label="Organization">
              <input key={organization.name} type="text" name="name" defaultValue={organization.name} required style={{ fontSize: "var(--step-2)", fontWeight: 600 }} />
            </Field>
          </InlineForm>
        ) : (
          <h1>{organization.name}</h1>
        )}
      </div>

      <section className="stack">
        <h2>Boards</h2>
        {organization.boards.length === 0 ? (
          <p className="muted">No Boards yet.</p>
        ) : (
          <ul className="list">
            {organization.boards.map((b) => (
              <li key={b.id}>
                <span className="grow">
                  <Link to={`/boards/${encodeURIComponent(b.id)}`}>{b.name}</Link>
                </span>
                <span className="muted">{organization.levels.find((l) => l.id === b.levelId)?.name}</span>
              </li>
            ))}
          </ul>
        )}
        {can.manageBoards &&
          (organization.levels.length === 0 ? (
            <p className="note">Boards each show one Level. Define the Levels below before creating a Board.</p>
          ) : (
            <InlineForm
              action="Create Board"
              onSubmit={async (form) => {
                let created: { id: string } | undefined;
                const ok = await run(async () => {
                  created = await api.createBoard(organizationId, text(form, "name"), text(form, "levelId"), DEFAULT_COLUMNS);
                });
                if (ok && created !== undefined) navigate(`/boards/${encodeURIComponent(created.id)}`);
                return ok;
              }}
            >
              <Field label="New Board" hint="It starts with To do, Doing and Done; change its Columns in Board settings.">
                <input type="text" name="name" required />
              </Field>
              <Field label="Level">
                <select name="levelId" defaultValue={organization.levels.at(-1)?.id}>
                  {organization.levels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </Field>
            </InlineForm>
          ))}
      </section>

      <Levels organization={organization} canAdminister={can.administer} run={run} />

      <section className="stack">
        <h2>Organizations beneath it</h2>
        {children.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ul className="list">
            {children.map((o) => (
              <li key={o.id}>
                <Link to={`/organizations/${encodeURIComponent(o.id)}`}>{o.name}</Link>
              </li>
            ))}
          </ul>
        )}
        {can.administer && (
          <InlineForm action="Create Organization" onSubmit={(form) => run(() => api.createOrganization(organizationId, text(form, "name")), "Organization created")}>
            <Field label="New Organization">
              <input type="text" name="name" required />
            </Field>
          </InlineForm>
        )}
        {can.administer && organization.parentId !== null && destinations.length > 0 && (
          <InlineForm action="Move" onSubmit={(form) => run(() => api.moveOrganization(organizationId, text(form, "parent")), "Moved")}>
            <Field label={`Move ${organization.name} beneath`} hint="Grants inherited from above follow its new position.">
              <select name="parent" required defaultValue="">
                <option value="" disabled>
                  Choose an Organization…
                </option>
                {destinations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </Field>
          </InlineForm>
        )}
      </section>

      <section className="stack">
        <h2>Members</h2>
        <Problem message={members.error} />
        <p className="muted">A Grant here covers {organization.name} and every Organization beneath it.</p>
        <MemberTable members={members.data ?? []} organizations={organizations} within={descendants} lineage={lineageOf(organizations, organizationId)} canGrant={can.grant} run={run} />
        {can.grant && <GrantForms organizationId={organizationId} members={members.data ?? []} oidc={loginMode.data?.mode === "oidc"} run={run} />}
      </section>
    </div>
  );
}

type Run = (action: () => Promise<unknown>, done?: string) => Promise<boolean>;

/** The Organization and its ancestors: where a Grant that covers it can sit. */
const lineageOf = (organizations: Organization[], organizationId: string): Set<string> => {
  const byId = new Map(organizations.map((o) => [o.id, o]));
  const lineage = new Set<string>();
  for (let o = byId.get(organizationId); o !== undefined; o = o.parentId === null ? undefined : byId.get(o.parentId)) lineage.add(o.id);
  return lineage;
};

function Levels({ organization, canAdminister, run }: { organization: Organization; canAdminister: boolean; run: Run }) {
  const [draft, setDraft] = useState("Initiative, Epic, Story");
  return (
    <section className="stack">
      <h2>Levels</h2>
      {organization.levels.length === 0 ? (
        <>
          <p className="muted">No Level Scheme applies here yet. Levels run from the portfolio down to a team's work, and every Organization beneath shares them.</p>
          {canAdminister && (
            <InlineForm
              action="Define Levels"
              onSubmit={() =>
                run(
                  () =>
                    api.defineLevelScheme(
                      organization.id,
                      draft.split(",").map((l) => l.trim()).filter(Boolean),
                    ),
                  "Levels defined",
                )
              }
            >
              <Field label="Levels, top first, separated by commas" hint="Levels can be renamed later and added at the top or bottom, but not removed or reordered.">
                <input type="text" value={draft} onChange={(event) => setDraft(event.currentTarget.value)} required />
              </Field>
            </InlineForm>
          )}
        </>
      ) : (
        <>
          <ol className="list" style={{ paddingLeft: 0 }}>
            {organization.levels.map((l) => (
              <li key={l.id}>
                {canAdminister && organization.definesLevelScheme ? (
                  <input
                    type="text"
                    aria-label={`Name of the ${l.name} Level`}
                    defaultValue={l.name}
                    onBlur={(event) => {
                      const name = event.currentTarget.value.trim();
                      if (name !== "" && name !== l.name) void run(() => api.renameLevel(l.id, name));
                    }}
                  />
                ) : (
                  <span>{l.name}</span>
                )}
              </li>
            ))}
          </ol>
          {!organization.definesLevelScheme && <p className="muted small">Inherited from an Organization above, where they can be changed.</p>}
          {canAdminister && organization.definesLevelScheme && (
            <InlineForm action="Add Level" onSubmit={(form) => run(() => api.addLevel(organization.id, text(form, "name"), text(form, "at") as "top" | "bottom"), "Level added")}>
              <Field label="New Level">
                <input type="text" name="name" required />
              </Field>
              <Field label="Where">
                <select name="at" defaultValue="bottom">
                  <option value="top">At the top</option>
                  <option value="bottom">At the bottom</option>
                </select>
              </Field>
            </InlineForm>
          )}
        </>
      )}
    </section>
  );
}

function MemberTable({ members, organizations, within, lineage, canGrant, run }: { members: Member[]; organizations: Organization[]; within: Set<string>; lineage: Set<string>; canGrant: boolean; run: Run }) {
  const { session } = useSigned();
  const nameOf = (id: string) => organizations.find((o) => o.id === id)?.name ?? "an Organization above";
  const relevant = members.map((m) => ({ ...m, grants: m.grants.filter((g) => within.has(g.organizationId) || lineage.has(g.organizationId)) })).filter((m) => m.grants.length > 0);
  if (relevant.length === 0) return <p className="muted">Nobody holds a Grant here yet.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Member</th>
          <th>Grants</th>
          {canGrant && <th>Account</th>}
        </tr>
      </thead>
      <tbody>
        {relevant.map((m) => (
          <tr key={m.id}>
            <td>
              {m.name}
              {m.disabled === true && <span className="muted small"> (disabled)</span>}
            </td>
            <td>
              <ul className="stack" style={{ gap: "0.25rem" }}>
                {m.grants.map((g) => (
                  <li key={g.id} className="row">
                    <span>
                      {g.role} on {nameOf(g.organizationId)}
                      {g.delegable && <span className="muted small"> (can make Grants)</span>}
                    </span>
                    {canGrant && (
                      <button className="button quiet" onClick={() => void run(() => api.revoke(g.id), "Grant revoked")}>
                        Revoke
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </td>
            {canGrant && (
              <td>
                {m.disabled === false && m.id !== session.memberId && (
                  <span className="row">
                    <button
                      className="button quiet"
                      onClick={() => {
                        const password = window.prompt(`A new password for ${m.name}. Their Sessions end, and they sign in with it next time.`);
                        if (password) void run(() => api.resetPassword(m.id, password), "Password reset");
                      }}
                    >
                      Reset password
                    </button>
                    <button
                      className="button quiet danger"
                      onClick={() => {
                        if (window.confirm(`Disable ${m.name}'s account? Their Grants are revoked and they are removed as Owner of unfinished work. This can't be undone.`)) void run(() => api.disable(m.id), "Account disabled");
                      }}
                    >
                      Disable
                    </button>
                  </span>
                )}
                {session.systemAdministrator && m.disabled === null && (
                  <button
                    className="button quiet danger"
                    onClick={() => {
                      if (window.confirm(`Offboard ${m.name}? Their Grants are revoked, they are removed as Owner of unfinished work, and their Sessions end.`)) void run(() => api.offboard(m.id, ""), "Offboarded");
                    }}
                  >
                    Offboard
                  </button>
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RoleFields() {
  return (
    <>
      <Field label="Role">
        <select name="role" defaultValue="Contributor">
          {ROLES.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </Field>
      <label className="check">
        <input type="checkbox" name="delegable" /> Can make Grants
      </label>
    </>
  );
}

function GrantForms({ organizationId, members, oidc, run }: { organizationId: string; members: Member[]; oidc: boolean; run: Run }) {
  const role = (form: FormData) => text(form, "role") as Role;
  const delegable = (form: FormData) => form.get("delegable") === "on";
  return (
    <div className="stack">
      {members.length > 0 && (
        <InlineForm action="Make Grant" onSubmit={(form) => run(() => api.grant(organizationId, { memberId: text(form, "memberId") }, role(form), delegable(form)), "Grant made")}>
          <Field label="Grant an existing Member a Role here">
            <select name="memberId" required defaultValue="">
              <option value="" disabled>
                Choose a Member…
              </option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
          <RoleFields />
        </InlineForm>
      )}
      {oidc ? (
        <InlineForm action="Grant by email" onSubmit={(form) => run(() => api.grant(organizationId, { email: text(form, "email") }, role(form), delegable(form)), "Grant made")}>
          <Field label="Grant someone new a Role here" hint="They hold it from the first time they sign in with this email.">
            <input type="email" name="email" required />
          </Field>
          <RoleFields />
        </InlineForm>
      ) : (
        <InlineForm
          action="Create account"
          onSubmit={(form) => run(() => api.createLocalAccount(organizationId, text(form, "username"), String(form.get("password") ?? ""), role(form), delegable(form)), "Account created")}
        >
          <Field label="Create an account for someone new" hint="Letters, digits, dots, underscores and hyphens.">
            <input type="text" name="username" required pattern="[A-Za-z0-9._\-]+" autoComplete="off" />
          </Field>
          <Field label="Their first password">
            <input type="password" name="password" required autoComplete="new-password" />
          </Field>
          <RoleFields />
        </InlineForm>
      )}
    </div>
  );
}

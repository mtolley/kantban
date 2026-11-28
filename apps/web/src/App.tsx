import { createContext, useContext, useEffect, useState } from "react";
import { Account } from "./Account.tsx";
import { api, currentToken, setToken, whenSignedOut, type Organization, type Session } from "./api.ts";
import { BoardPage } from "./Board.tsx";
import { InstallPage } from "./Install.tsx";
import { OrganizationPage } from "./Organization.tsx";
import { Link, navigate, useAddress } from "./router.tsx";
import { SignIn, SignInCallback } from "./SignIn.tsx";
import { TreePage } from "./Tree.tsx";
import { Problem, Toasts, useLoad } from "./ui.tsx";
import { WorkItemPanel } from "./WorkItem.tsx";

type Signed = { session: Session; organizations: Organization[]; reloadOrganizations: () => Promise<void> };
const SignedContext = createContext<Signed | undefined>(undefined);
/** Who is signed in and the Organizations they can see. */
export const useSigned = (): Signed => useContext(SignedContext)!;

export function App() {
  const [signedIn, setSignedIn] = useState(currentToken() !== null);
  const { path } = useAddress();
  useEffect(() => whenSignedOut(() => setSignedIn(false)), []);
  const enter = (token: string) => {
    setToken(token);
    setSignedIn(true);
  };
  return (
    <Toasts>
      {path === "/sign-in/callback" ? <SignInCallback onSignedIn={enter} /> : signedIn ? <Shell onSignOut={() => setSignedIn(false)} /> : <SignIn onSignedIn={enter} />}
    </Toasts>
  );
}

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const session = useLoad(api.session, "session");
  const organizations = useLoad(api.organizations, "organizations");
  const install = useLoad(api.loginMode, "login-mode");
  const { path, query } = useAddress();
  if (session.data === undefined || organizations.data === undefined) {
    return (
      <div className="page-pad">
        <Problem message={session.error ?? organizations.error} />
      </div>
    );
  }
  const signOut = async () => {
    await api.signOut().catch(() => {});
    setToken(null);
    navigate("/");
    onSignOut();
  };
  const item = query.get("item");
  const [, section, id, extra] = path.split("/");
  return (
    <SignedContext.Provider value={{ session: session.data, organizations: organizations.data, reloadOrganizations: organizations.reload }}>
      <div className="shell">
        <aside className="rail">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            kantban
          </Link>
          <nav aria-label="Organizations and Boards">
            <OrganizationTree organizations={organizations.data} parentId={null} path={path} />
          </nav>
          {install.data?.evaluation === true && (
            <p className="evaluation" title="This install runs on kantban's embedded database. Use Postgres for real work.">
              Evaluation install: not for production
            </p>
          )}
          <div className="me">
            <strong>{session.data.name}</strong>
            <div className="links">
              <Link to="/account">Account</Link>
              {session.data.systemAdministrator && <Link to="/install">Sign-in settings</Link>}
              <button onClick={() => void signOut()}>Sign out</button>
            </div>
          </div>
        </aside>
        <main className="page">
          {section === "boards" && id !== undefined ? (
            <BoardPage boardId={decodeURIComponent(id)} />
          ) : section === "work-items" && id !== undefined && extra === "tree" ? (
            <TreePage workItemId={decodeURIComponent(id)} />
          ) : section === "organizations" && id !== undefined ? (
            <OrganizationPage organizationId={decodeURIComponent(id)} />
          ) : section === "account" ? (
            <Account />
          ) : section === "install" ? (
            <InstallPage />
          ) : (
            <Home />
          )}
        </main>
        {item !== null && <WorkItemPanel workItemId={item} />}
      </div>
    </SignedContext.Provider>
  );
}

/** The Organizations a Member can see, as a tree. Those whose parent is out of sight start the tree. */
function OrganizationTree({ organizations, parentId, path }: { organizations: Organization[]; parentId: string | null; path: string }) {
  const known = new Set(organizations.map((o) => o.id));
  const here = organizations.filter((o) => (parentId === null ? o.parentId === null || !known.has(o.parentId) : o.parentId === parentId));
  if (here.length === 0) return null;
  return (
    <ul className={parentId === null ? undefined : "children"}>
      {here.map((o) => (
        <li key={o.id}>
          <Link to={`/organizations/${encodeURIComponent(o.id)}`} className="org" current={path === `/organizations/${encodeURIComponent(o.id)}`}>
            {o.name}
          </Link>
          {o.boards.map((b) => (
            <Link key={b.id} to={`/boards/${encodeURIComponent(b.id)}`} className="board-link" current={path === `/boards/${encodeURIComponent(b.id)}`}>
              <span>{b.name}</span>
              <span className="level">{o.levels.find((l) => l.id === b.levelId)?.name}</span>
            </Link>
          ))}
          <OrganizationTree organizations={organizations} parentId={o.id} path={path} />
        </li>
      ))}
    </ul>
  );
}

function Home() {
  const { organizations, session } = useSigned();
  const boards = organizations.flatMap((o) => o.boards.map((b) => ({ ...b, organization: o })));
  return (
    <div className="page-pad stack-lg">
      <h1>Your Boards</h1>
      {boards.length === 0 ? (
        <p className="note">
          {organizations.length === 0
            ? "You can't see any Organizations yet. Ask an administrator for a Grant on the Organization you work in."
            : session.systemAdministrator
              ? "There are no Boards yet. Open an Organization to define its Levels and create its first Board."
              : "The Organizations you can see have no Boards yet."}
        </p>
      ) : (
        <ul className="list">
          {boards.map((b) => (
            <li key={b.id}>
              <span className="grow">
                <Link to={`/boards/${encodeURIComponent(b.id)}`}>{b.name}</Link>
              </span>
              <span className="muted">
                {b.organization.levels.find((l) => l.id === b.levelId)?.name} in {b.organization.name}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

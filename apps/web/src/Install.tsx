import { useState } from "react";
import { api } from "./api.ts";
import { Field, InlineForm, Problem, text, useAct, useLoad } from "./ui.tsx";

/** How the install signs Members in: for System Administrators (ADR 0005, ADR 0010). */
export function InstallPage() {
  const install = useLoad(api.install, "install");
  const members = useLoad(api.members, "members");
  const act = useAct();
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ migrated: { username: string; email: string }[]; unmatched: string[] } | undefined>();
  if (install.data === undefined) return <div className="page-pad"><Problem message={install.error} /></div>;
  const { loginMode, identityProvider } = install.data;
  const redirectUri = `${window.location.origin}/sign-in/callback`;
  // Local Accounts that the migration would consider: everyone with one but System Administrators.
  const accounts = (members.data ?? []).flatMap((m) => (m.disabled === false && !m.systemAdministrator && m.username !== null ? [{ id: m.id, username: m.username }] : []));
  const switchTo = async (mode: "local" | "oidc") => {
    const given = Object.fromEntries(Object.entries(emails).filter(([, email]) => email.trim() !== ""));
    const ok = await act(async () => setResult(await api.setLoginMode(mode, mode === "oidc" ? given : {})), mode === "oidc" ? "Members now sign in through the identity provider" : "Members now sign in with Local Accounts");
    if (ok) await install.reload();
  };

  return (
    <div className="page-pad stack-lg">
      <div className="stack">
        <h1>Sign-in settings</h1>
        <p className="muted">
          {loginMode === "oidc"
            ? "Members sign in through the identity provider. System Administrators can still sign in with their passwords, in case it is unavailable."
            : "Members sign in with usernames and passwords kept by kantban."}
        </p>
      </div>

      <section className="stack">
        <h2>Identity provider</h2>
        <p className="muted">
          Any OpenID Connect provider. Register kantban there as a web application with the redirect address <code>{redirectUri}</code>.
        </p>
        <InlineForm
          action="Save identity provider"
          onSubmit={async (form) => {
            const ok = await act(
              () => api.setIdentityProvider({ issuer: text(form, "issuer"), clientId: text(form, "clientId"), clientSecret: String(form.get("clientSecret") ?? ""), redirectUri }),
              "Identity provider saved",
            );
            if (ok) await install.reload();
            return false;
          }}
        >
          <Field label="Issuer address">
            <input type="url" name="issuer" required defaultValue={identityProvider?.issuer ?? ""} placeholder="https://login.example.com" />
          </Field>
          <Field label="Client ID">
            <input type="text" name="clientId" required defaultValue={identityProvider?.clientId ?? ""} />
          </Field>
          <Field label="Client secret" hint={identityProvider === null ? undefined : "Enter it again to change anything; it is never shown."}>
            <input type="password" name="clientSecret" required autoComplete="off" />
          </Field>
        </InlineForm>
      </section>

      <section className="stack">
        <h2>Login Mode</h2>
        {result !== undefined && (result.migrated.length > 0 || result.unmatched.length > 0) && (
          <p className="note good">
            {result.migrated.length} {result.migrated.length === 1 ? "Member was" : "Members were"} matched to an email and will keep their Grants and History.
            {result.unmatched.length > 0 && ` Not matched, and no longer able to sign in: ${result.unmatched.join(", ")}.`}
          </p>
        )}
        {loginMode === "oidc" ? (
          <div className="stack">
            <p>Going back lets Local Accounts sign in again and signs out everyone who came through the identity provider.</p>
            <div>
              <button className="button" onClick={() => void switchTo("local")}>
                Switch to Local Accounts
              </button>
            </div>
          </div>
        ) : identityProvider === null ? (
          <p className="note">Save an identity provider above before switching.</p>
        ) : (
          <div className="stack">
            <p>
              Switching signs out everyone but System Administrators. Give the email each person uses at the identity provider and they keep their Grants, Ownership and History.
              Anyone left blank can no longer sign in, unless an earlier switch already matched them; they can be given Grants by email afterwards, as a new Member.
            </p>
            {accounts.length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>Local Account</th>
                    <th>Email at the identity provider</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((m) => (
                    <tr key={m.id}>
                      <td>{m.username}</td>
                      <td>
                        <input type="email" aria-label={`Email for ${m.username}`} value={emails[m.username] ?? ""} onChange={(event) => setEmails({ ...emails, [m.username]: event.currentTarget.value })} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div>
              <button
                className="button primary"
                onClick={() => {
                  if (window.confirm("Switch to signing in through the identity provider? Everyone but System Administrators is signed out now.")) void switchTo("oidc");
                }}
              >
                Switch to the identity provider
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

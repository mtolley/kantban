import { useState } from "react";
import { api } from "./api.ts";
import { useSigned } from "./App.tsx";
import { date, dateTime } from "./format.ts";
import { Field, InlineForm, Problem, text, useAct, useLoad } from "./ui.tsx";

export function Account() {
  const { session } = useSigned();
  const tokens = useLoad(api.tokens, "tokens");
  const act = useAct();
  const [created, setCreated] = useState<string | undefined>();
  return (
    <div className="page-pad stack-lg">
      <div className="stack">
        <h1>{session.name}</h1>
        <p className="muted">{session.systemAdministrator ? "System Administrator. " : ""}{session.loginMethod === "oidc" ? "You sign in through your organisation's identity provider." : `You sign in as ${session.username}.`}</p>
      </div>

      {session.loginMethod === "local" && (
        <section className="stack">
          <h2>Password</h2>
          <InlineForm
            action="Change password"
            onSubmit={(form) => act(() => api.changePassword(String(form.get("current") ?? ""), String(form.get("next") ?? "")), "Password changed. Your other Sessions have ended.")}
          >
            <Field label="Current password">
              <input type="password" name="current" required autoComplete="current-password" />
            </Field>
            <Field label="New password">
              <input type="password" name="next" required autoComplete="new-password" />
            </Field>
          </InlineForm>
        </section>
      )}

      <section className="stack">
        <h2>Personal Access Tokens</h2>
        <p className="muted">A token lets a script or integration use the API as you, with everything you can do. Give each one its own token so you can revoke it alone.</p>
        <Problem message={tokens.error} />
        {created !== undefined && (
          <p className="note good">
            Copy this token now; it won't be shown again. <span className="secret">{created}</span>
          </p>
        )}
        {tokens.data !== undefined && tokens.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Last used</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tokens.data.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{t.lastUsedAt === t.createdAt ? "Never" : dateTime(t.lastUsedAt)}</td>
                  <td>{date(t.expiresAt)}</td>
                  <td>
                    <button className="button quiet danger" onClick={() => void act(() => api.revokeToken(t.id), "Token revoked").then(() => tokens.reload())}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <InlineForm
          action="Create token"
          onSubmit={async (form) => {
            const ok = await act(async () => setCreated((await api.createToken(text(form, "name"), Number(form.get("days")))).token));
            if (ok) await tokens.reload();
            return ok;
          }}
        >
          <Field label="What will use it?">
            <input type="text" name="name" required placeholder="Nightly report" />
          </Field>
          <Field label="Expires after">
            <select name="days" defaultValue="90">
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
            </select>
          </Field>
        </InlineForm>
      </section>
    </div>
  );
}

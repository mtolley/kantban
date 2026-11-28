import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { navigate } from "./router.tsx";
import { Field, messageOf, Problem, useLoad } from "./ui.tsx";

const STATE_KEY = "kantban.oidc-state";

export function SignIn({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const mode = useLoad(api.loginMode, "login-mode");
  const [error, setError] = useState<string | undefined>(new URLSearchParams(window.location.search).get("problem") ?? undefined);
  const [busy, setBusy] = useState(false);
  const [withPassword, setWithPassword] = useState(false);

  const local = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      onSignedIn((await api.signIn(String(form.get("username")), String(form.get("password")))).token);
    } catch (problem) {
      setError(messageOf(problem));
    }
    setBusy(false);
  };
  const oidc = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const { authorizationUrl, state } = await api.startOidc();
      // Checked when the identity provider sends the browser back, so only a sign-in begun here is finished here.
      sessionStorage.setItem(STATE_KEY, state);
      window.location.assign(authorizationUrl);
    } catch (problem) {
      setError(messageOf(problem));
      setBusy(false);
    }
  };

  const passwordForm = (
    <form className="stack" onSubmit={(event) => void local(event)}>
      <Field label="Username">
        <input type="text" name="username" autoComplete="username" required autoFocus />
      </Field>
      <Field label="Password">
        <input type="password" name="password" autoComplete="current-password" required />
      </Field>
      <button className="button primary" disabled={busy}>
        Sign in
      </button>
    </form>
  );

  return (
    <div className="sign-in">
      <section className="flow">
        <div className="stack-lg">
          <h1>See the work move.</h1>
          <p>Every team's Board, and how its work rolls up through each Level of the enterprise.</p>
        </div>
        <div className="lanes" aria-hidden="true">
          <div style={{ ["--state" as string]: "var(--not-started)" }}>
            Not Started
            <i />
            <i />
            <i />
          </div>
          <div style={{ ["--state" as string]: "var(--in-progress)" }}>
            In Progress
            <i />
            <i />
          </div>
          <div style={{ ["--state" as string]: "#43a46b" }}>
            Done
            <i />
          </div>
        </div>
      </section>
      <section className="form">
        <h2>Sign in to kantban</h2>
        <Problem message={error ?? mode.error} />
        {mode.data?.mode === "oidc" ? (
          <>
            <button className="button primary" onClick={() => void oidc()} disabled={busy}>
              Sign in with your organisation account
            </button>
            {withPassword ? (
              passwordForm
            ) : (
              <button className="button quiet" onClick={() => setWithPassword(true)}>
                System Administrator? Sign in with a password
              </button>
            )}
          </>
        ) : (
          mode.data !== undefined && passwordForm
        )}
      </section>
    </div>
  );
}

/** Where the identity provider sends the browser back: finishes the sign-in it began. */
export function SignInCallback({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const query = new URLSearchParams(window.location.search);
    const [code, state, expected] = [query.get("code"), query.get("state"), sessionStorage.getItem(STATE_KEY)];
    sessionStorage.removeItem(STATE_KEY);
    const fail = (message: string) => navigate(`/?problem=${encodeURIComponent(message)}`, { replace: true });
    if (code === null || state === null || expected === null || state !== expected) {
      return fail(query.get("error_description") ?? "That sign-in could not be completed. Start again.");
    }
    api.finishOidc(code, state).then(
      ({ token }) => {
        navigate("/", { replace: true });
        onSignedIn(token);
      },
      (problem: unknown) => fail(messageOf(problem)),
    );
  }, [onSignedIn]);
  return <div className="page-pad">Signing you in…</div>;
}

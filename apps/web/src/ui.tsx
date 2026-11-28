import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, type State } from "./api.ts";

export const messageOf = (error: unknown): string => (error instanceof ApiError || error instanceof Error ? error.message : "Something went wrong.");

/** Loads something, and again whenever `key` changes or `reload` is called. Keeps showing the last value while it reloads. */
export function useLoad<T>(load: () => Promise<T>, key: string): { data: T | undefined; error: string | undefined; reload: () => Promise<void> } {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key });
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(async () => {
    try {
      const data = await latest.current();
      setState((s) => (s.key === key ? { key, data } : s));
    } catch (error) {
      setState((s) => (s.key === key ? { ...s, error: messageOf(error) } : s));
    }
  }, [key]);
  useEffect(() => {
    setState({ key });
    void reload();
  }, [key, reload]);
  return state.key === key ? { data: state.data, error: state.error, reload } : { data: undefined, error: undefined, reload };
}

const ToastContext = createContext<(message: string, kind?: "error" | "info") => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function Toasts({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; kind: "error" | "info" } | undefined>();
  const show = useCallback((message: string, kind: "error" | "info" = "info") => setToast({ message, kind }), []);
  useEffect(() => {
    if (toast === undefined) return;
    const timer = setTimeout(() => setToast(undefined), toast.kind === "error" ? 7000 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast !== undefined && (
        <div className={`toast ${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
          {toast.message}
        </div>
      )}
    </ToastContext.Provider>
  );
}

/** Runs an action, telling the person if it was refused. Returns whether it succeeded. */
export function useAct(): (action: () => Promise<unknown>, done?: string) => Promise<boolean> {
  const toast = useToast();
  return useCallback(
    async (action, done) => {
      try {
        await action();
        if (done !== undefined) toast(done);
        return true;
      } catch (error) {
        toast(messageOf(error), "error");
        return false;
      }
    },
    [toast],
  );
}

export function Problem({ message }: { message: string | undefined }) {
  return message === undefined ? null : (
    <p className="note error" role="alert">
      {message}
    </p>
  );
}

export function StateMark({ state }: { state: State }) {
  return (
    <span className="state" data-state={state}>
      {state}
    </span>
  );
}

/** A small form on one line: its fields, then a button named for what it does. Clears itself when the action succeeds. */
export function InlineForm({ action, onSubmit, children, disabled }: { action: string; onSubmit: (form: FormData) => Promise<boolean>; children: ReactNode; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    const ok = await onSubmit(new FormData(form));
    setBusy(false);
    if (ok) form.reset();
  };
  return (
    <form className="inline-form" onSubmit={(event) => void submit(event)}>
      {children}
      <button className="button primary" disabled={busy || disabled}>
        {action}
      </button>
    </form>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return (
    <label className="field">
      {label}
      {hint !== undefined && <span className="hint">{hint}</span>}
      {children}
    </label>
  );
}

export const text = (form: FormData, name: string): string => String(form.get(name) ?? "").trim();

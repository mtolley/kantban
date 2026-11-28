import type { IdentityProviderSettings } from "./db/schema.ts";
import type { Queryable } from "./db/store.ts";

export type LoginMode = "local" | "oidc";
export type Install = { loginMode: LoginMode; identityProvider: IdentityProviderSettings | null };

/** The install-wide settings: its Login Mode (ADR 0005) and its identity provider, if one has been set. */
export async function readInstall(db: Queryable): Promise<Install> {
  const row = await db.selectFrom("install").select(["login_mode", "identity_provider"]).executeTakeFirstOrThrow();
  return { loginMode: row.login_mode === "oidc" ? "oidc" : "local", identityProvider: row.identity_provider };
}

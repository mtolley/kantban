import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { IdentityProviderSettings } from "./db/schema.ts";
import type { Queryable } from "./db/store.ts";

/** How long someone has to authenticate at the identity provider and come back. */
const SIGN_IN_WINDOW = 10 * 60 * 1000;
const DISCOVERY_LIFETIME = 60 * 60 * 1000;
const TIMEOUT = 10_000;

type Discovery = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
};
const discovered = new Map<string, { at: number; document: Discovery; keys: ReturnType<typeof createRemoteJWKSet> }>();

const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");
const random = () => randomBytes(32).toString("base64url");

/** The identity provider's own description of itself; throws if it cannot be read or is not for this issuer. */
export async function discover(issuer: string, { fresh = false } = {}): Promise<{ document: Discovery; keys: ReturnType<typeof createRemoteJWKSet> }> {
  const known = discovered.get(issuer);
  if (!fresh && known !== undefined && Date.now() - known.at < DISCOVERY_LIFETIME) return known;
  const response = await fetch(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) throw new Error(`The identity provider answered ${response.status} to discovery`);
  const document = (await response.json()) as Discovery;
  if (document.issuer !== issuer) throw new Error(`The identity provider calls itself ${document.issuer}, not ${issuer}`);
  for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    if (typeof document[key] !== "string") throw new Error(`The identity provider's discovery document has no ${key}`);
  }
  const entry = { at: Date.now(), document, keys: createRemoteJWKSet(new URL(document.jwks_uri)) };
  discovered.set(issuer, entry);
  return entry;
}

/**
 * Begins a sign-in (authorization code with PKCE): returns where to send the browser, and the state it will
 * come back with. What must be remembered until then is kept in the database, so any replica can finish it.
 */
export async function beginSignIn(db: Queryable, idp: IdentityProviderSettings, now: Date): Promise<{ authorizationUrl: string; state: string }> {
  const { document } = await discover(idp.issuer);
  const [state, nonce, verifier] = [random(), random(), random()];
  await db.deleteFrom("oidc_sign_ins").where("created_at", "<", new Date(now.getTime() - SIGN_IN_WINDOW)).execute();
  await db.insertInto("oidc_sign_ins").values({ state_hash: sha256(state), nonce, code_verifier: verifier, created_at: now }).execute();
  const url = new URL(document.authorization_endpoint);
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: idp.clientId,
    redirect_uri: idp.redirectUri,
    scope: idp.scopes,
    state,
    nonce,
    code_challenge: sha256(verifier),
    code_challenge_method: "S256",
  })) {
    url.searchParams.set(name, value);
  }
  return { authorizationUrl: url.toString(), state };
}

export type Claims = { subject: string; email: string | undefined; emailVerified: boolean; name: string | undefined; refreshToken: string | undefined };

/**
 * Finishes a sign-in: the state must be one begun here and not yet used, the code is exchanged at the identity
 * provider, and the ID token must be signed by it, meant for this client and answer this very sign-in.
 * Returns who signed in, or undefined if any of that fails.
 */
export async function completeSignIn(
  db: Queryable,
  idp: IdentityProviderSettings,
  { code, state }: { code: string; state: string },
  now: Date,
): Promise<Claims | undefined> {
  const begun = await db.deleteFrom("oidc_sign_ins").where("state_hash", "=", sha256(state)).returningAll().executeTakeFirst();
  if (begun === undefined || now.getTime() - begun.created_at.getTime() > SIGN_IN_WINDOW) return undefined;
  try {
    const { document, keys } = await discover(idp.issuer);
    const tokens = await tokenRequest(idp, document, { grant_type: "authorization_code", code, redirect_uri: idp.redirectUri, code_verifier: begun.code_verifier });
    if (tokens === undefined || typeof tokens.id_token !== "string") return undefined;
    const { payload } = await jwtVerify(tokens.id_token, keys, { issuer: idp.issuer, audience: idp.clientId });
    if (payload.nonce !== begun.nonce || typeof payload.sub !== "string" || payload.sub === "") return undefined;
    return {
      subject: payload.sub,
      email: typeof payload.email === "string" && payload.email !== "" ? payload.email : undefined,
      // Only an email the identity provider vouches for may claim Grants waiting for that email.
      emailVerified: payload.email_verified === true,
      name: typeof payload.name === "string" && payload.name !== "" ? payload.name : undefined,
      refreshToken: typeof tokens.refresh_token === "string" ? tokens.refresh_token : undefined,
    };
  } catch {
    return undefined;
  }
}

/**
 * Asks the identity provider whether a signed-in person may still sign in, by refreshing their tokens.
 * "refused" means it said no; "unknown" means it could not be asked, which is never held against anyone.
 */
export async function reconfirm(idp: IdentityProviderSettings, refreshToken: string): Promise<{ refreshToken: string } | "refused" | "unknown"> {
  try {
    const { document } = await discover(idp.issuer);
    const response = await rawTokenRequest(idp, document, { grant_type: "refresh_token", refresh_token: refreshToken });
    if (response.ok) {
      const tokens = (await response.json()) as { refresh_token?: unknown };
      // Providers that rotate refresh tokens send the next one; the others keep the one we hold.
      return { refreshToken: typeof tokens.refresh_token === "string" ? tokens.refresh_token : refreshToken };
    }
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    return response.status === 400 && body.error === "invalid_grant" ? "refused" : "unknown";
  } catch {
    return "unknown";
  }
}

async function tokenRequest(idp: IdentityProviderSettings, document: Discovery, form: Record<string, string>): Promise<Record<string, unknown> | undefined> {
  const response = await rawTokenRequest(idp, document, form);
  return response.ok ? ((await response.json()) as Record<string, unknown>) : undefined;
}

function rawTokenRequest(idp: IdentityProviderSettings, document: Discovery, form: Record<string, string>): Promise<Response> {
  // HTTP Basic is the method every provider must support; use the form only where a provider rules Basic out.
  const methods = document.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  const basic = methods.includes("client_secret_basic") || !methods.includes("client_secret_post");
  const body = new URLSearchParams(basic ? form : { ...form, client_id: idp.clientId, client_secret: idp.clientSecret });
  const credentials = Buffer.from(`${encodeURIComponent(idp.clientId)}:${encodeURIComponent(idp.clientSecret)}`).toString("base64");
  return fetch(document.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...(basic ? { authorization: `Basic ${credentials}` } : {}) },
    body,
    signal: AbortSignal.timeout(TIMEOUT),
  });
}

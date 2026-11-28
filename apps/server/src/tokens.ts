import { createHash, randomBytes } from "node:crypto";
import type { Queryable } from "./db/store.ts";
import { readInstall } from "./install.ts";
import { reconfirm } from "./oidc.ts";

const HOUR = 60 * 60 * 1000;
export const SESSION_IDLE = 12 * HOUR;
export const SESSION_LIFETIME = 7 * 24 * HOUR;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Issues a Session token (ADR 0008). Only its hash is stored; the token itself is returned once. It is good only
 * while the Member's Local Account stays on the credential version it was issued under.
 */
export async function issueSession(db: Queryable, memberId: string, now: Date, credentialVersion?: number): Promise<string> {
  const version =
    credentialVersion ??
    (await db.selectFrom("local_accounts").select("credential_version").where("member_id", "=", memberId).executeTakeFirst())?.credential_version ??
    null;
  const token = randomBytes(32).toString("base64url");
  await db
    .insertInto("tokens")
    .values({
      hash: hashOf(token),
      member_id: memberId,
      kind: "session",
      created_at: now,
      last_used_at: now,
      expires_at: new Date(now.getTime() + SESSION_LIFETIME),
      credential_version: version,
    })
    .execute();
  return token;
}

/**
 * Issues a Session to someone who has just signed in through the identity provider. It does not hang on any
 * password; instead it is re-confirmed with the identity provider from time to time (see `stillConfirmed`).
 */
export async function issueOidcSession(db: Queryable, memberId: string, now: Date, refreshToken: string | undefined): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db
    .insertInto("tokens")
    .values({
      hash: hashOf(token),
      member_id: memberId,
      kind: "session",
      created_at: now,
      last_used_at: now,
      expires_at: new Date(now.getTime() + SESSION_LIFETIME),
      credential_version: null,
      idp_refresh_token: refreshToken ?? null,
      idp_checked_at: now,
    })
    .execute();
  return token;
}

const RECONFIRM_EVERY = HOUR;

/**
 * Whether a Session begun through the identity provider still stands. Once an hour, on use, kantban refreshes
 * the sign-in there; if the identity provider refuses, as it does for someone it has disabled, the Session ends.
 * Only one request at a time asks, so a provider that rotates refresh tokens never sees one used twice. A
 * refusal ends this Session and nothing more: providers also refuse for reasons that say nothing about the
 * person, such as their own session timing out, so Grants are never revoked on this signal (ADR 0010).
 */
export async function stillConfirmed(db: Queryable, token: string, now: Date): Promise<boolean> {
  const hash = hashOf(token);
  const due = await db
    .updateTable("tokens")
    .set({ idp_checked_at: now })
    .where("hash", "=", hash)
    .where("idp_refresh_token", "is not", null)
    .where("idp_checked_at", "<=", new Date(now.getTime() - RECONFIRM_EVERY))
    .returning("idp_refresh_token")
    .executeTakeFirst();
  if (due === undefined) return true;
  const { identityProvider } = await readInstall(db);
  if (identityProvider === null) return true;
  const answer = await reconfirm(identityProvider, due.idp_refresh_token!);
  if (answer === "refused") {
    await db.deleteFrom("tokens").where("hash", "=", hash).execute();
    return false;
  }
  if (answer !== "unknown") await db.updateTable("tokens").set({ idp_refresh_token: answer.refreshToken }).where("hash", "=", hash).execute();
  return true;
}

export const PERSONAL_ACCESS_TOKEN_DAYS = { default: 90, longest: 365 };

/** Issues a Personal Access Token: shown once, stored only as a hash, and good until it expires or is revoked. */
export async function issuePersonalAccessToken(
  db: Queryable,
  token: { id: string; memberId: string; name: string; expiresAt: Date },
  now: Date,
): Promise<string> {
  const secret = `kbp_${randomBytes(32).toString("base64url")}`;
  await db
    .insertInto("tokens")
    .values({
      hash: hashOf(secret),
      member_id: token.memberId,
      kind: "personalAccessToken",
      created_at: now,
      last_used_at: now,
      expires_at: token.expiresAt,
      credential_version: null,
      id: token.id,
      name: token.name,
    })
    .execute();
  return secret;
}

/**
 * The Member a bearer token belongs to, if it is current. Using it keeps an idle Session alive, unless `use` is
 * false: an open event stream re-checking its token is not activity.
 */
export async function authenticate(db: Queryable, token: string, now: Date, options: { use?: boolean } = {}): Promise<string | undefined> {
  return (await identify(db, token, now, options))?.memberId;
}

/** As `authenticate`, also saying whether the token is a Session's or a Personal Access Token. */
export async function identify(
  db: Queryable,
  token: string,
  now: Date,
  { use = true }: { use?: boolean } = {},
): Promise<{ memberId: string; kind: "session" | "personalAccessToken" } | undefined> {
  const hash = hashOf(token);
  const found = await db
    .selectFrom("tokens")
    .leftJoin("local_accounts as a", "a.member_id", "tokens.member_id")
    .select(["tokens.member_id", "tokens.kind", "tokens.last_used_at", "tokens.expires_at", "tokens.credential_version", "tokens.idp_checked_at", "a.disabled", "a.credential_version as current_version"])
    .where("hash", "=", hash)
    .executeTakeFirst();
  if (found === undefined) return undefined;
  const idleSince = now.getTime() - found.last_used_at.getTime();
  // A disabled account, or a password changed since a Session was issued, ends it whatever raced with what.
  // A Personal Access Token is not tied to the password: it lasts until it expires or is revoked.
  const local = found.kind === "session" && found.idp_checked_at === null;
  const stale = local && found.current_version !== null && found.current_version !== found.credential_version;
  const superseded = found.disabled === true || stale;
  if (superseded || now >= found.expires_at || (found.kind === "session" && idleSince >= SESSION_IDLE)) {
    await db.deleteFrom("tokens").where("hash", "=", hash).execute();
    return undefined;
  }
  if (use) await db.updateTable("tokens").set({ last_used_at: now }).where("hash", "=", hash).execute();
  return { memberId: found.member_id, kind: found.kind === "session" ? "session" : "personalAccessToken" };
}

export async function revokeToken(db: Queryable, token: string): Promise<void> {
  await db.deleteFrom("tokens").where("hash", "=", hashOf(token)).execute();
}

export async function revokeAllTokens(db: Queryable, memberId: string): Promise<void> {
  await db.deleteFrom("tokens").where("member_id", "=", memberId).execute();
}

/**
 * Moves a Local Account to a new credential version, so every Session issued before stops working. When the
 * Member changed their own password, the Session they did it from (`keep`) carries on and so do their Personal
 * Access Tokens; otherwise (a reset or disabling) every token of theirs is revoked.
 */
export async function supersedeCredentials(db: Queryable, memberId: string, keep?: string): Promise<void> {
  const updated = await db
    .updateTable("local_accounts")
    .set((eb) => ({ credential_version: eb("credential_version", "+", 1) }))
    .where("member_id", "=", memberId)
    .returning("credential_version")
    .executeTakeFirst();
  if (keep !== undefined && updated !== undefined) {
    await db.updateTable("tokens").set({ credential_version: updated.credential_version }).where("hash", "=", hashOf(keep)).execute();
  }
  if (keep === undefined) await revokeAllTokens(db, memberId);
  else await db.deleteFrom("tokens").where("member_id", "=", memberId).where("kind", "=", "session").where("hash", "!=", hashOf(keep)).execute();
}

import { createHash, randomBytes } from "node:crypto";
import type { Queryable } from "./db/store.ts";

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
 * The Member a bearer token belongs to, if it is current. Using it keeps an idle Session alive, unless `use` is
 * false: an open event stream re-checking its token is not activity.
 */
export async function authenticate(db: Queryable, token: string, now: Date, { use = true }: { use?: boolean } = {}): Promise<string | undefined> {
  const hash = hashOf(token);
  const found = await db
    .selectFrom("tokens")
    .leftJoin("local_accounts as a", "a.member_id", "tokens.member_id")
    .select(["tokens.member_id", "tokens.kind", "tokens.last_used_at", "tokens.expires_at", "tokens.credential_version", "a.disabled", "a.credential_version as current_version"])
    .where("hash", "=", hash)
    .executeTakeFirst();
  if (found === undefined) return undefined;
  const idleSince = now.getTime() - found.last_used_at.getTime();
  // A disabled account, or a password changed since the token was issued, ends it whatever raced with what.
  const superseded = found.disabled === true || (found.current_version !== null && found.current_version !== found.credential_version);
  if (superseded || now >= found.expires_at || (found.kind === "session" && idleSince >= SESSION_IDLE)) {
    await db.deleteFrom("tokens").where("hash", "=", hash).execute();
    return undefined;
  }
  if (use) await db.updateTable("tokens").set({ last_used_at: now }).where("hash", "=", hash).execute();
  return found.member_id;
}

export async function revokeToken(db: Queryable, token: string): Promise<void> {
  await db.deleteFrom("tokens").where("hash", "=", hashOf(token)).execute();
}

export async function revokeAllTokens(db: Queryable, memberId: string, except?: string): Promise<void> {
  let query = db.deleteFrom("tokens").where("member_id", "=", memberId);
  if (except !== undefined) query = query.where("hash", "!=", hashOf(except));
  await query.execute();
}

/** Moves a Local Account to a new credential version, so every token issued before stops working. */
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
  await revokeAllTokens(db, memberId, keep);
}

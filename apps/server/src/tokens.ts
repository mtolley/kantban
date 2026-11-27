import { createHash, randomBytes } from "node:crypto";
import type { Queryable } from "./db/store.ts";

const HOUR = 60 * 60 * 1000;
export const SESSION_IDLE = 12 * HOUR;
export const SESSION_LIFETIME = 7 * 24 * HOUR;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** Issues a Session token (ADR 0008). Only its hash is stored; the token itself is returned once. */
export async function issueSession(db: Queryable, memberId: string, now: Date): Promise<string> {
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
    })
    .execute();
  return token;
}

/** The Member a bearer token belongs to, if it is current; using it keeps an idle Session alive. */
export async function authenticate(db: Queryable, token: string, now: Date): Promise<string | undefined> {
  const hash = hashOf(token);
  const found = await db.selectFrom("tokens").selectAll().where("hash", "=", hash).executeTakeFirst();
  if (found === undefined) return undefined;
  const idleSince = now.getTime() - found.last_used_at.getTime();
  if (now >= found.expires_at || (found.kind === "session" && idleSince >= SESSION_IDLE)) {
    await db.deleteFrom("tokens").where("hash", "=", hash).execute();
    return undefined;
  }
  await db.updateTable("tokens").set({ last_used_at: now }).where("hash", "=", hash).execute();
  return found.member_id;
}

export async function revokeToken(db: Queryable, token: string): Promise<void> {
  await db.deleteFrom("tokens").where("hash", "=", hashOf(token)).execute();
}

export async function revokeAllTokens(db: Queryable, memberId: string): Promise<void> {
  await db.deleteFrom("tokens").where("member_id", "=", memberId).execute();
}

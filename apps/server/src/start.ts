import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { install } from "@kantban/domain";
import { buildApp } from "./app.ts";
import { purgeIdempotencyKeys } from "./commands/run-command.ts";
import { connect, migrateToLatest, type Db } from "./db/connect.ts";
import { appendHistory, seedSnapshot } from "./db/store.ts";
import { uuidv7 } from "./ids.ts";
import { listenForBoardChanges } from "./live/board-changes.ts";
import { hashPassword } from "./passwords.ts";

export type InstallSettings = { adminUsername?: string | undefined; adminPassword?: string | undefined; enterpriseName?: string | undefined };

/**
 * Brings the database up to date and, on a brand-new install, creates the Root Organization and the first
 * System Administrator from the settings. Later starts leave everything as it is.
 */
export async function prepare(db: Db, settings: InstallSettings, now: () => Date): Promise<void> {
  await migrateToLatest(db);
  await db.transaction().execute(async (tx) => {
    const existing = await tx.selectFrom("organizations").select("id").limit(1).executeTakeFirst();
    if (existing !== undefined) return;
    const { adminUsername, adminPassword } = settings;
    if (!adminUsername || !adminPassword) {
      throw new Error("This is a new install: set KANTBAN_ADMIN_USERNAME and KANTBAN_ADMIN_PASSWORD for its first System Administrator.");
    }
    const at = now();
    const administrator = { memberId: uuidv7(at), username: adminUsername };
    const installed = install({ rootOrganizationId: uuidv7(at), rootName: settings.enterpriseName || "Enterprise", administrator }, at);
    await seedSnapshot(tx, installed.snapshot);
    await tx
      .updateTable("local_accounts")
      .set({ password_hash: await hashPassword(adminPassword) })
      .where("member_id", "=", administrator.memberId)
      .execute();
    await appendHistory(tx, installed.history);
  });
}

/** Starts the server from its environment. */
export async function start(env: Record<string, string | undefined> = process.env): Promise<void> {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("Set DATABASE_URL to the Postgres database kantban should use.");
  const db = connect(databaseUrl);
  const now = () => new Date();
  await prepare(
    db,
    { adminUsername: env.KANTBAN_ADMIN_USERNAME, adminPassword: env.KANTBAN_ADMIN_PASSWORD, enterpriseName: env.KANTBAN_ENTERPRISE_NAME },
    now,
  );
  const trustedProxies = (env.KANTBAN_TRUSTED_PROXIES ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const changes = await listenForBoardChanges(databaseUrl);
  // The built web app: where KANTBAN_WEB_ROOT says, or beside the server in a checkout or distribution.
  const beside = resolve(import.meta.dirname, "../../web/dist");
  const webRoot = env.KANTBAN_WEB_ROOT ?? (existsSync(beside) ? beside : undefined);
  const app = buildApp({ db, now, trustedProxies, changes, ...(webRoot === undefined ? {} : { webRoot }) });
  // Idempotency keys last 24 hours; clear out the lapsed ones hourly.
  setInterval(() => void purgeIdempotencyKeys(db, now()).catch((error: unknown) => app.log.error(error)), 60 * 60 * 1000).unref();
  await app.listen({ host: env.HOST ?? "0.0.0.0", port: Number(env.PORT ?? 8080) });
}

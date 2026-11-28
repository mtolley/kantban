import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { install } from "@kantban/domain";
import { buildApp } from "./app.ts";
import { purgeIdempotencyKeys } from "./commands/run-command.ts";
import { connect, migrateToLatest, type Db } from "./db/connect.ts";
import { appendHistory, seedSnapshot } from "./db/store.ts";
import { uuidv7 } from "./ids.ts";
import { listenForBoardChanges, listenForEmbeddedBoardChanges } from "./live/board-changes.ts";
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

/** What the command line asks for: `--name value` or `--name=value`, and bare flags. */
export function options(argv: string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const argument = argv[i]!;
    if (!argument.startsWith("--")) continue;
    const equals = argument.indexOf("=");
    const next = argv[i + 1];
    // Only the first = separates: a database address may hold more.
    if (equals >= 0) found.set(argument.slice(2, equals), argument.slice(equals + 1));
    else if (next !== undefined && !next.startsWith("--")) found.set(argument.slice(2), argv[++i]!);
    else found.set(argument.slice(2), "");
  }
  return found;
}

/**
 * Starts the server from its environment and command line. With a database address (DATABASE_URL or
 * --database-url) it uses that Postgres. With --embedded and no address it runs on a database embedded in its
 * own process and kept in --data-dir: for evaluation, never for production.
 */
export async function start(env: Record<string, string | undefined> = process.env, argv: string[] = process.argv.slice(2)): Promise<void> {
  const asked = options(argv);
  const databaseUrl = asked.get("database-url") || env.DATABASE_URL;
  const embedded = databaseUrl ? undefined : asked.has("embedded") ? await openEmbedded(asked.get("data-dir") || env.KANTBAN_DATA_DIR || "kantban-data") : undefined;
  if (!databaseUrl && embedded === undefined) throw new Error("Set DATABASE_URL to the Postgres database kantban should use.");
  const db = embedded?.db ?? connect(databaseUrl!);
  const now = () => new Date();

  // An evaluation install with no administrator named gets one, with a password shown once.
  const firstStart = embedded !== undefined && !env.KANTBAN_ADMIN_PASSWORD && !(await hasBeenInstalled(db));
  const adminUsername = env.KANTBAN_ADMIN_USERNAME || (embedded === undefined ? undefined : "admin");
  const adminPassword = env.KANTBAN_ADMIN_PASSWORD || (firstStart ? randomBytes(9).toString("base64url") : undefined);
  await prepare(db, { adminUsername, adminPassword, enterpriseName: env.KANTBAN_ENTERPRISE_NAME }, now);

  const trustedProxies = (env.KANTBAN_TRUSTED_PROXIES ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const changes = embedded === undefined ? await listenForBoardChanges(databaseUrl!) : await listenForEmbeddedBoardChanges(embedded.pglite);
  // The built web app: where KANTBAN_WEB_ROOT says, or beside the server in a distribution or a checkout.
  const webRoot = [env.KANTBAN_WEB_ROOT, resolve(import.meta.dirname, "web"), resolve(import.meta.dirname, "../../web/dist")].find(
    (candidate) => candidate !== undefined && candidate !== "" && existsSync(resolve(candidate, "index.html")),
  );
  const app = buildApp({ db, now, trustedProxies, changes, evaluation: embedded !== undefined, ...(webRoot === undefined ? {} : { webRoot }) });
  // Idempotency keys last 24 hours; clear out the lapsed ones hourly.
  setInterval(() => void purgeIdempotencyKeys(db, now()).catch((error: unknown) => app.log.error(error)), 60 * 60 * 1000).unref();
  const port = Number(asked.get("port") || env.PORT || 8080);
  await app.listen({ host: env.HOST ?? "0.0.0.0", port });

  const stop = () => {
    void app
      .close()
      .then(() => changes.close())
      .then(() => db.destroy())
      .finally(() => process.exit(0));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);

  console.log(`kantban ${process.env.KANTBAN_VERSION ?? "(development)"} is listening on port ${port}${webRoot === undefined ? " (API only: no built web app was found)" : ""}`);
  if (embedded !== undefined) {
    console.log("EVALUATION MODE: running on the embedded database. Not for production; give --database-url to use Postgres.");
    if (firstStart) console.log(`First start: sign in as "${adminUsername}" with the password ${adminPassword} and change it under Account. It is not shown again.`);
  }
}

async function openEmbedded(dataDir: string) {
  // Loaded only when asked for, so a production server never touches it.
  const { connectEmbedded } = await import("./db/embedded.ts");
  return connectEmbedded(resolve(dataDir));
}

/** Whether this database already holds an install. False before the first migration has ever run. */
async function hasBeenInstalled(db: Db): Promise<boolean> {
  try {
    return (await db.selectFrom("organizations").select("id").limit(1).executeTakeFirst()) !== undefined;
  } catch {
    return false;
  }
}

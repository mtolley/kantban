import { PGlite } from "@electric-sql/pglite";
import { ltree } from "@electric-sql/pglite/contrib/ltree";
import {
  CompiledQuery,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type QueryResult,
} from "kysely";
import type { Db } from "./connect.ts";
import type { Database } from "./schema.ts";

/**
 * Postgres embedded in the server's own process (PGlite), for evaluating kantban without installing a database.
 * It is real Postgres, so everything behaves as it does in production, but it is one process with one
 * connection and its data sits in a local directory: not for production (see docs/architecture.md).
 */
export type Embedded = { db: Db; pglite: PGlite };

/** Opens (creating if need be) an embedded database in `dataDir`, or one held in memory when it is undefined. */
export async function connectEmbedded(dataDir?: string): Promise<Embedded> {
  const pglite = await PGlite.create({ ...(dataDir === undefined ? {} : { dataDir }), extensions: { ltree } });
  return { pglite, db: new Kysely<Database>({ dialect: new EmbeddedDialect(pglite) }) };
}

class EmbeddedDialect implements Dialect {
  readonly #pglite: PGlite;
  constructor(pglite: PGlite) {
    this.#pglite = pglite;
  }
  createAdapter = () => new PostgresAdapter();
  createQueryCompiler = () => new PostgresQueryCompiler();
  createIntrospector = (db: Kysely<unknown>) => new PostgresIntrospector(db);
  createDriver = (): Driver => new EmbeddedDriver(this.#pglite);
}

/**
 * PGlite has a single session, so the driver hands out its one connection to one user at a time: a query, or a
 * whole transaction, waits for whoever holds it.
 */
class EmbeddedDriver implements Driver {
  readonly #connection: DatabaseConnection;
  readonly #pglite: PGlite;
  #held: Promise<void> = Promise.resolve();
  #release: (() => void) | undefined;

  constructor(pglite: PGlite) {
    this.#pglite = pglite;
    this.#connection = {
      async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
        // As the pg driver does: a query without parameters may hold several statements (migrations do).
        const result =
          query.parameters.length === 0
            ? ((await pglite.exec(query.sql)).at(-1) as { rows: R[]; affectedRows?: number } | undefined) ?? { rows: [] }
            : await pglite.query<R>(query.sql, [...query.parameters]);
        return { rows: result.rows, ...(result.affectedRows === undefined ? {} : { numAffectedRows: BigInt(result.affectedRows) }) };
      },
      // eslint-disable-next-line require-yield
      async *streamQuery() {
        throw new Error("The embedded database does not stream results");
      },
    };
  }

  async init(): Promise<void> {}

  async acquireConnection(): Promise<DatabaseConnection> {
    const previous = this.#held;
    let release!: () => void;
    this.#held = new Promise<void>((resolve) => (release = resolve));
    await previous;
    this.#release = release;
    return this.#connection;
  }

  async beginTransaction(connection: DatabaseConnection, settings: { isolationLevel?: string }): Promise<void> {
    const isolation = settings.isolationLevel === undefined ? "" : ` ISOLATION LEVEL ${settings.isolationLevel.toUpperCase()}`;
    await connection.executeQuery(CompiledQuery.raw(`BEGIN${isolation}`));
  }
  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw("COMMIT"));
  }
  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw("ROLLBACK"));
  }
  async releaseConnection(): Promise<void> {
    const release = this.#release;
    this.#release = undefined;
    release?.();
  }
  async destroy(): Promise<void> {
    await this.#pglite.close();
  }
}

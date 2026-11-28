# kantban architecture

Technical decisions for the prototype. Domain rules are in [spec.md](./spec.md), terms in [GLOSSARY.md](../GLOSSARY.md), and trade-offs in [adr/](./adr).

## Code layout

A pnpm workspace monorepo, TypeScript throughout:

- `packages/domain`: pure domain logic with no I/O (ADR 0004).
- `apps/server`: Fastify HTTP API, persistence, sign-in, live updates.
- `apps/web`: React single-page app built with Vite and served by the server. It has no router or state library: one page, routed by address, that re-fetches what it shows. The server sends it under a strict Content-Security-Policy.

## API

REST under a `/v1` path prefix; changes within a version are additive only. Resources are modelled the way integrators expect (`GET /v1/boards/{id}`, `POST /v1/boards/{id}/work-items`, `PATCH /v1/work-items/{id}`, `POST /v1/organizations/{id}/grants`, …), and each write endpoint maps to exactly one domain command. Moving and reordering are action sub-resources (`POST /v1/work-items/{id}/move`, `…/reorder`) so that each stays one command. The OpenAPI document is served at `/v1/openapi.json`, generated from the same Zod schemas that validate every request and response. The domain classifies each refusal, and the API answers `forbidden` with 403, `notFound` with 404, `conflict` with 409 and `invalid` with 422; a Board the Member cannot see is a 404, so its existence does not leak. The API is code-first: Zod schemas validate requests and provide TypeScript types, and the OpenAPI spec is generated from them.

## Data

- Postgres only (ADR 0003).
- Current-state tables plus History, written in the same transaction (ADR 0002).
- Derived State is recomputed in the same transaction as the change, walking up every ancestor (one per Level). Each ancestor's change gets its own History entry.
- Flow metrics are computed from History when they are viewed. Caching can be added if they prove slow.
- The Organization tree is stored as `ltree` paths with a GiST index. Visibility is a single indexed query over the descendants of a Member's Granted Organizations. Moving an Organization rewrites its subtree's paths in the same transaction.

## Commands and persistence

- Each command runs as load → `execute` → persist inside one Postgres `SERIALIZABLE` transaction, retried a few times on a serialization conflict. Postgres advisory locks per Board are the fallback if conflicts on busy Boards become a problem.
- Loading builds a partial Snapshot per command kind (ADR 0007).
- Current state lives in relational tables: `organizations` (with `ltree` path), `grants`, `level_schemes`, `boards`, `columns`, `work_items` (with `rank`).
- History is one append-only `history` table: `at`, `actor`, `kind`, a JSON `payload`, and indexed `work_item_id`, `board_id` and `organization_id` columns for metrics and audit queries.
- Database access uses Kysely over `pg` (both pure JS), with Kysely's migrator. There is no ORM: the domain is the model.
- The server generates UUIDv7 identities and passes them into commands. Write endpoints accept an optional `Idempotency-Key` header; keys are kept for 24 hours so client retries never apply a command twice.

## Reads

- Reads load rows with SQL and then call the domain's pure functions (`visibilityOf`, `workItemMetrics`, `boardMetrics`, `workItemsIn`) on that partial Snapshot, so every rule lives only in the domain. A read that proves slow may be optimised in SQL, guarded by an equivalence test against the domain function.
- First read endpoints: `GET /v1/boards/{id}` (Columns with ordered Work Item cards; needs full visibility), `GET /v1/work-items/{id}` (with parent and children summaries, filtered by visibility), `GET /v1/work-items/{id}/tree` (portfolio drill-down at summary level), `GET /v1/boards/{id}/metrics` and `GET /v1/work-items/{id}/metrics`, and `GET /v1/work-items/{id}/history`.

## Administration

Every domain command that shapes the enterprise has its own endpoint: Organizations (create, rename, move), Grants (grant, revoke), Level Schemes (define, rename a Level, add a Level at the top or bottom), Boards and Columns (create, add, rename, remap, reorder, remove, WIP Limits). `GET /v1/organizations` returns the Organizations a Member can see, top down, with their Levels, Boards and the Member's own Grants. The identity of anything created is read from the History the command produced, so a retry with the same `Idempotency-Key` answers with the original.

## Loaders

SQL loaders live in `apps/server/src/loaders/`. Each must return exactly the domain's `neighbourhood(snapshot, command)`. Their tests seed Postgres from random Snapshots made by the generator exported at `@kantban/domain/testing`, and compare.

## Runtime

- The server is stateless: sessions live in Postgres, and replicas coordinate only through Postgres.
- Boards update live via Server-Sent Events at `GET /v1/boards/{id}/events` (ADR 0009). An event says only that the Board changed, and the client re-fetches it. Each command's transaction issues `NOTIFY` with the Boards it touched, so every replica hears of a change once it commits. Each stream re-checks its token and the Member's view of the Board before every event and on a 30-second heartbeat, and ends with `accessEnded` when either check fails.
- Sign-in uses OIDC or Local Accounts according to Login Mode (ADR 0005). In OIDC Login Mode the server is the OIDC client and issues its own Session afterwards (ADR 0010). The Login Mode and the identity provider are set through the API by a System Administrator and stored in Postgres.
- Authentication is by opaque bearer token in the `Authorization` header; there are no cookies and no JWTs (ADR 0008). A Session's token expires after 12 hours idle or 7 days at most and is deleted on sign-out or offboarding.
- On first start with an empty database, the server creates the Root Organization and one System Administrator's Local Account from `KANTBAN_ADMIN_USERNAME` and `KANTBAN_ADMIN_PASSWORD` (recorded in History as done by `system`), and refuses to start without them. Later starts ignore them.
- Each Local Account has a credential version that moves on every password change, reset or disable; a token is good only for the version it was issued under, so no race can leave an old password with a working Session. Attempts at a password for one username and address queue behind a Postgres advisory lock, so parallel guesses cannot outrun the lockout.
- Behind a load balancer, `KANTBAN_TRUSTED_PROXIES` lists the proxies whose `X-Forwarded-For` is believed, so lockout sees real client addresses.
- Local Account passwords are stored only as Argon2id hashes (a WebAssembly implementation) and never enter the domain or History.
- Integrations use Personal Access Tokens: they act as the Member who created them, are shown once and stored only as a hash, expire within a year, and can be revoked by their Member or a System Administrator. Creating and revoking them is recorded in History.

## Deliverables

All of them are made from one build, `pnpm dist`, which bundles the server into a single file with esbuild and puts the built web app and the embedded database's files beside it in `dist/kantban`. Nothing in it is compiled for a platform.

- **Container image**: `dist/kantban` on `node:22-slim`, published to GitHub Container Registry. The customer supplies Postgres.
- **docker-compose.yml**: the image plus Postgres, for evaluation.
- **Helm chart** (`deploy/helm/kantban`): runs any number of stateless replicas. It bundles Postgres by default as a simple StatefulSet on the official `postgres` image, for easy evaluation; `postgresql.enabled: false` switches to an external database for production. The chart's install notes warn that the bundled database is for evaluation only.
- **Local distribution**: a zip per platform (linux-x64, linux-arm64, macOS-arm64, windows-x64) containing a pinned Node runtime, `dist/kantban` and launch scripts (`kantban`, `kantban.cmd`). Nothing needs to be installed first; it is not packaged as a single executable. By default it runs in evaluation mode on embedded PGlite, clearly labelled not for production in the console and in the web app. `--database-url` points it at a real Postgres instead.

### Evaluation mode

PGlite is Postgres compiled to WebAssembly, so the same migrations and SQL run unchanged, `ltree` and `LISTEN/NOTIFY` included. It has a single session, so `apps/server/src/db/embedded.ts` gives Kysely one connection that a query or a whole transaction holds at a time. Code must therefore never query outside a transaction it is inside. CI runs the server's HTTP tests a second time against the embedded database to hold that line.

## Dependencies

Prefer pure-JS or WebAssembly packages over native add-ons (e.g. Argon2), so every platform's distribution can be built on one Linux CI runner. A native add-on is acceptable when genuinely needed, at the cost of per-platform builds.

## Testing

- `packages/domain`: in-memory unit tests, no database.
- `apps/server`: tests against real Postgres in Docker through Testcontainers. Migrations run once into a template database, and each test file gets a fresh copy.

## CI (GitHub Actions)

- **Every pull request and push to `main`**: typecheck, domain tests (which include the ADR 0004 import rule), web tests, server tests against Postgres and again against the embedded database, the distribution build, and `helm lint`.
- **Version tags**: build the zipped distributions, publish the container image for amd64 and arm64, package the Helm chart, and attach the zips and chart to a GitHub release.

## Build order

The server is built in vertical slices, each reviewed before the next:

1. Foundations: workspace and Fastify app, Postgres schema and migrations, `runCommand` (load → execute → persist, `SERIALIZABLE` retries, idempotency keys), Testcontainers.
2. Sign-in: Local Login Mode and sessions.
3. The Board: `GET /v1/boards/{id}`, adding, moving and reordering Work Items, the OpenAPI spec.
4. Live updates: Server-Sent Events for a Board.
5. Everything else: remaining endpoints, OIDC, Personal Access Tokens, packaging (container, zip, Helm).

# kantban

Kanban for large, matrix-organized enterprises. Every team has its own Board, and work rolls up through the Levels of the enterprise (for example Story, Epic, Initiative), so a portfolio manager can see the flow of work across thousands of teams.

kantban is self-hosted: one install per enterprise, a single server process and Postgres.

- **Boards** show one Level of work for one Organization. Columns map to three States (Not Started, In Progress, Done). WIP Limits are soft: going over is allowed and recorded as a Breach.
- **Roll-up.** A Work Item with children takes its State from them, across Organizations.
- **Rights** follow the Organization tree. A Grant covers an Organization and everything beneath it.
- **Flow metrics** at every Level: Throughput, Cycle Time, Work Item Age, WIP, Breaches, Reopens and open Dependencies.
- **Live updates.** Boards change on screen as colleagues work.
- **Sign-in** with Local Accounts or any OpenID Connect identity provider.
- **An API for everything** the web app does, with Personal Access Tokens for integrations.

The terms are defined in [GLOSSARY.md](GLOSSARY.md), the rules in [docs/spec.md](docs/spec.md), and the technical design in [docs/architecture.md](docs/architecture.md) and [docs/adr](docs/adr).

## Try it

Each of these gives you kantban at <http://localhost:8080>.

### From a checkout, with nothing but Node 22 and pnpm

```sh
pnpm install
pnpm dist
dist/kantban/kantban
```

This runs in **evaluation mode**, on a database embedded in the server and kept in `./kantban-data`. The first start prints the administrator's password once. Evaluation mode is for trying kantban, not for real work: it is a single process and nothing backs the data up.

Released versions are also published as a zip per platform (Linux x64 and arm64, macOS arm64, Windows x64) that includes its own Node runtime. Unzip it and run `kantban` (or `kantban.cmd`).

### With Docker Compose

```sh
echo "KANTBAN_ADMIN_PASSWORD=choose-a-password" > .env
docker compose up --build
```

Sign in as `admin` with that password.

### On Kubernetes

```sh
helm install kantban deploy/helm/kantban --set admin.password=choose-a-password
```

The chart bundles a single Postgres pod so that this works at once. That database is for evaluation only. For production, give it a Postgres you manage:

```sh
helm install kantban deploy/helm/kantban \
  --set admin.password=choose-a-password \
  --set postgresql.enabled=false \
  --set externalDatabase.url=postgres://user:password@host:5432/kantban
```

## First steps after signing in

1. Open the top Organization and define its Levels, top first (for example `Initiative, Epic, Story`).
2. Create Organizations beneath it for your divisions and teams.
3. Create a Board in each, at the Level that team works at.
4. Under Members, create accounts and give each person a Role: Viewer, Contributor, Board Manager or Organization Administrator.

## Configuration

The server reads these from its environment.

| Setting | Meaning |
| --- | --- |
| `DATABASE_URL` | The Postgres database to use. kantban is tested with Postgres 18 and needs the `ltree` extension available. Also `--database-url`. |
| `KANTBAN_ADMIN_USERNAME`, `KANTBAN_ADMIN_PASSWORD` | The first System Administrator. Used only when starting on an empty database. |
| `KANTBAN_ENTERPRISE_NAME` | The name of the top Organization. Used only on first start. Default `Enterprise`. |
| `PORT` | The port to listen on. Default `8080`. Also `--port`. |
| `KANTBAN_TRUSTED_PROXIES` | Comma-separated addresses or ranges of proxies whose `X-Forwarded-For` is believed, so sign-in lockout sees real client addresses. Set it whenever kantban is behind a proxy: otherwise three wrong passwords for a username lock that username out for everyone. |
| `KANTBAN_WEB_ROOT` | Where the built web app is, if not beside the server. |
| `KANTBAN_DATA_DIR` | Where evaluation mode keeps its database. Default `./kantban-data`. Also `--data-dir`. |

Run any number of server replicas against one Postgres; they hold no state of their own. Put TLS in front with your usual proxy or ingress. Live updates are long-lived HTTP responses, so the proxy must not buffer them and should allow at least 60 seconds between bytes.

To sign Members in through your identity provider, sign in as a System Administrator and open **Sign-in settings**. Register kantban at the identity provider as a web application with the redirect address shown there.

## The API

Everything is under `/v1`, and the OpenAPI description is served at `/v1/openapi.json`. Send a Session token or a Personal Access Token as `Authorization: Bearer …`. Create a Personal Access Token under **Account**.

```sh
curl -H "Authorization: Bearer $KANTBAN_TOKEN" http://localhost:8080/v1/organizations
```

Write endpoints accept an `Idempotency-Key` header, honoured for 24 hours, so a retried request is never applied twice.

## Developing

```sh
pnpm install
pnpm test        # server tests need Docker: they start Postgres 18 with Testcontainers
pnpm typecheck
```

To work on the web app with hot reload, run the server and Vite side by side:

```sh
DATABASE_URL=postgres://… KANTBAN_ADMIN_USERNAME=admin KANTBAN_ADMIN_PASSWORD=… pnpm start
pnpm --filter @kantban/web dev
```

The code is a pnpm workspace:

- `packages/domain`: every rule, as pure TypeScript with no I/O.
- `apps/server`: the HTTP API, persistence, sign-in and live updates.
- `apps/web`: the React web app, served by the server.

## Licence

See [LICENSE](LICENSE).

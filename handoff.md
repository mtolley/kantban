# Handoff: kantban, 28 November 2026

A fresh session should read this file first, then `GLOSSARY.md`, `docs/spec.md`, `docs/architecture.md` and `docs/adr/`. Those four hold every agreed decision; this file holds only where the work stands and what is still open.

## Mandate (given 28 November 2026)

The user said: take kantban through to the finished product. They authorised every architectural and technical choice until v1.0 is checked in, tested and ready for them to use, and asked to be consulted only if something is actually dangerous. So: no design questions; record decisions in the docs as they are made. Commit and fast-forward `main` locally. **Do not push to GitHub and do not push a tag** (a version tag publishes a container image); leave that to the user.

## Plan to v1.0 (tick these off as they land on `main`)

- [x] Slice 4, live updates (ADR 0009), merged to `main`.
- [x] Rest of the API: `GET /v1/work-items/{id}`, `…/tree`, `…/history`, `…/metrics`, `GET /v1/boards/{id}/metrics`; Dependencies, Owners, archiving, re-parenting, hand-over to another Board, offboarding; cards show open Dependencies and Reopens, Boards show Breaches; a member directory; idempotency keys deleted after 24 hours.
- [x] Personal Access Tokens (managing them takes a Session; they survive the Member's own password change but not a reset, disabling or offboarding).
- [x] Login Mode and OIDC (ADR 0010): the migration takes a username-to-email map; a refused refresh ends the Session but does not offboard.
- [x] `apps/web`: React + Vite single-page app, served by the server (`KANTBAN_WEB_ROOT`, or `apps/web/dist` beside it). Checked by hand in Chrome: sign-in, Board, drag and drop, live updates, Work Item panel, tree, Organization page.
- [x] Packaging and CI: `pnpm dist` (esbuild bundle), Dockerfile, docker-compose, Helm chart, evaluation mode on PGlite, zip packaging script, GitHub Actions. Verified: the bundle in evaluation mode, the image under Docker Compose, `helm lint` and `helm template`. Not verified: the chart on a real cluster, `scripts/package-distribution.sh` (it downloads Node), and the workflows (never run on GitHub).
- [ ] Final pass: code review, browser end-to-end test, README, tag `v1.0.0` locally.

## Where things stand

- Everything listed as done in the plan is on `main` locally; `origin/main` is behind.
- Tests when this was last updated: 221 domain, 140 server, 5 web, all passing; typecheck clean.
- Server tests share a fixture, `apps/server/src/test/enterprise.ts`. Deliberate-break checks have been run only for live updates so far; run one over the later slices in the final pass.

## How we work (the user expects this)

- **Design first.** Put open design questions to the user before building, numbered, each with a recommendation, using the grilling format. Record agreed decisions in the glossary, spec, architecture doc or an ADR straight away.
- **Test first.** Agree the seams before writing tests: the domain is tested through `execute` and its queries, the server through HTTP. Write a failing test, see it fail for the right reason, then write the minimum code that passes. Say so when a test passes as soon as it's written.
- **Prove the tests have teeth.** After each slice, deliberately break the code and confirm the tests fail, then restore it. Property tests use `fast-check`; check their generated scenarios are rich enough (the first generator was too thin, and found nothing until it was fixed).
- **Smoke-test the real server** after significant server changes: a throwaway `postgres:18` container, then `node src/main.ts`, then `curl`. It has caught bugs the unit tests could not, such as TypeScript syntax that Node's type stripping cannot run.
- **Git:** one branch per slice. Make small commits, each ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Merge to `main` by fast-forward and push only when the user says so; they usually want to review first.
- **Reviews:** `/code-review high <branch>` for correctness and `/simplify` for quality. Fix findings test-first and report honestly what was skipped.

## Practicalities

- **Run everything:** `pnpm -r test` and `pnpm -r typecheck`. The server tests need **Docker running**, because they use Testcontainers with Postgres 18.
- **Deep property search:** `PROPERTY_RUNS=50000 npx vitest run src/neighbourhood.test.ts --testTimeout=600000` in `packages/domain`.
- **Run the server:** `pnpm --filter @kantban/server start`, with these settings:
  - `DATABASE_URL`
  - `KANTBAN_ADMIN_USERNAME` and `KANTBAN_ADMIN_PASSWORD`, needed only on first start
  - `KANTBAN_ENTERPRISE_NAME`, `KANTBAN_TRUSTED_PROXIES`, `PORT` (all optional)
- **Toolchain:** Node 22 runs TypeScript directly (`erasableSyntaxOnly` is on, so no parameter properties or enums). TypeScript 7, Vitest 5, pnpm 8 (old; upgrading is worthwhile), Fastify 5, Kysely (its migrator is imported from `kysely/migration`), Zod 4 with `fastify-type-provider-zod`.

## Known open items

- **OpenAPI** is generated as 3.0.3; switching to 3.1 is a small option change if integrators need it.
- **pnpm 8** is old; upgrading is worthwhile.

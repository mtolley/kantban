# Handoff: kantban, 28 November 2026

A fresh session should read this file first, then `GLOSSARY.md`, `docs/spec.md`, `docs/architecture.md` and `docs/adr/`. Those four hold every agreed decision; this file holds only where the work stands and what is still open.

## Where things stand: v1.0.0 is built

The user asked on 28 November 2026 for kantban to be taken through to a finished v1.0, authorising every architectural and technical choice along the way. That is done and on `main` locally, tagged `v1.0.0` locally.

**Nothing has been pushed.** `origin/main` is still at the administration API. Pushing the `v1.0.0` tag runs `.github/workflows/release.yml`, which publishes a container image and a GitHub release, so pushing is the user's call.

What v1.0 contains, beyond what `main` had before:

- Live updates (ADR 0009).
- The rest of the API: Work Item detail, tree, History and metrics; Board metrics; Owners, parents, archiving, hand-over, Dependencies; search; a member directory; offboarding; idempotency keys that lapse after 24 hours.
- Personal Access Tokens.
- Login Mode and OIDC sign-in with the one-time migration (ADR 0010).
- `apps/web`, the React web app, served by the server.
- Packaging: `pnpm dist`, Dockerfile, `docker-compose.yml`, the Helm chart in `deploy/helm/kantban`, evaluation mode on embedded PGlite, and GitHub Actions.

Tests: 221 domain, 150 server, 5 web, all passing; the server's HTTP tests also pass against the embedded database (127 tests); typecheck clean.

### How it was verified

- Server behaviour is covered by tests through HTTP. Live updates and the review fixes were written strictly test-first; in the other slices some tests were written alongside the code rather than before it. The code was then deliberately broken to prove the tests notice: 16 breaks for live updates (all caught) and 28 for the later slices. Of those 28, 24 were caught at once, 3 exposed weak tests that were then strengthened and now catch them, and 1 (search ignoring visibility) changes nothing because a second filter does the same job.
- An independent review of everything after live updates found ten defects; all are fixed, each with a test (see the commit "Fix the review's findings").
- The web app was driven by hand in Chrome against the real server and against the built distribution: sign-in, the Board, drag and drop, live updates from another client, the Work Item panel, the tree, Organization and Member administration, tokens, sign-in settings, and a Viewer's read-only Board.
- The bundle was run in evaluation mode (seeded through the API, live stream, restart with data kept), and the container image under Docker Compose.

### Not verified, so treat with care

- **OIDC against a real identity provider.** It is tested against a small provider written for the tests (`apps/server/src/test/identity-provider.ts`), not against Entra, Okta or Keycloak. The web app's OIDC screens have not been driven in a browser.
- **The Helm chart on a cluster.** Only `helm lint` and `helm template` were run.
- **`scripts/package-distribution.sh`.** It downloads Node from nodejs.org, so it was only syntax-checked.
- **The GitHub workflows.** They have never run.
- **The web app has no automated UI tests**, only unit tests of its pure helpers. Dialogs that use the browser's own confirm and prompt (archive, disable, offboard, reset password) were not exercised by hand either.
- **Scale.** Nothing has been load-tested. Board and metrics reads load a Work Item's whole family; fine for evaluation, unmeasured for thousands of teams.

### Decisions made under the mandate that the user may want to revisit

- A Member disabled in the identity provider loses their Sessions within the hour but is **not offboarded automatically**, and their Personal Access Tokens keep working until revoked or offboarded (ADR 0010). The spec had asked for automatic offboarding; OIDC gives no reliable signal for it.
- The OIDC migration takes a username-to-email map, because usernames cannot be emails.
- Personal Access Tokens cannot manage tokens, change or reset passwords; they survive their Member's own password change.
- The identity provider's client secret is stored in the database in plain text.
- Evaluation mode generates the administrator's password and prints it once.
- ESLint was not added: the ADR 0004 import rule is enforced by a domain test instead.

## How we work (the user expects this)

- **Design first.** Put open design questions to the user before building, numbered, each with a recommendation, using the grilling format. Record agreed decisions in the glossary, spec, architecture doc or an ADR straight away.
- **Test first.** Agree the seams before writing tests: the domain is tested through `execute` and its queries, the server through HTTP. Write a failing test, see it fail for the right reason, then write the minimum code that passes. Say so when a test passes as soon as it's written.
- **Prove the tests have teeth.** After each slice, deliberately break the code and confirm the tests fail, then restore it. Property tests use `fast-check`; check their generated scenarios are rich enough (the first generator was too thin, and found nothing until it was fixed).
- **Smoke-test the real server** after significant server changes: a throwaway `postgres:18` container, then `node src/main.ts`, then `curl`. It has caught bugs the unit tests could not, such as TypeScript syntax that Node's type stripping cannot run.
- **Git:** one branch per slice. Make small commits, each ending with the `Co-Authored-By` line for the model doing the work. Merge to `main` by fast-forward and push only when the user says so; they usually want to review first.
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

- Everything under "Not verified" above.
- The web app shows metrics for the last 30 days only; the API takes any period.
- Organizations and Boards cannot be archived (the glossary allows for it; no command exists).
- No audit export, which the glossary mentions under System Administrator.
- **OpenAPI** is generated as 3.0.3; switching to 3.1 is a small option change if integrators need it.
- **pnpm 8** is old; upgrading is worthwhile.

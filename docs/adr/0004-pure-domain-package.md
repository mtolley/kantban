# The domain is a pure package that depends on nothing

All domain rules live in `packages/domain`: rights, roll-up, derived State and metrics. It is plain TypeScript with no I/O, no framework and no database access. It must never import from `apps/*`, and a lint rule enforces this. `apps/server` loads data, calls the domain and persists the results. We chose this so the hardest rules can be tested exhaustively and quickly in memory, and so the domain never takes a shape dictated by Postgres or HTTP.

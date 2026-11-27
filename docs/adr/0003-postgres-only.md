# Postgres is the only supported database

kantban runs on Postgres and nothing else, even though self-hosted enterprises sometimes ask for SQL Server or Oracle. The rights engine, Organization tree queries, History and derived roll-ups rely on Postgres-specific features and transactional guarantees. Supporting a second database would mean coding to the lowest common denominator and testing everything twice. Tests run against real Postgres too, never SQLite or a mock, so what is tested is what is shipped.

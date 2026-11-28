# Live updates say only that a Board changed

`GET /v1/boards/{id}/events` is a Server-Sent Events stream. Its events say only that the Board changed. The client then fetches `GET /v1/boards/{id}` again, grouping changes that arrive close together into one fetch. We rejected sending History entries for the client to apply, because the client would need the domain's rules (State, queue order, visibility) to apply them, against ADR 0004. If re-fetching proves too costly, the fallback is to send the whole Board view with each change.

- **Catching up.** The client fetches the Board whenever the stream opens or reopens, after its `ready` event. There is no replay and no `Last-Event-ID`. Each `changed` event carries the History position it reflects, for debugging only.
- **What notifies a Board.** Every committed command that changes something shown on it:
  - Work Items on it being added, moved, reordered, edited, archived or given new Owners
  - derived State that moves its Work Items
  - Breaches on it
  - hand-overs to or from it, which notify both Boards
  - changes to the Board, its Columns or its WIP Limits
  - changes to a Work Item whose children are on it, since each card shows its parent's summary
- **Across replicas.** `runCommand` issues `NOTIFY` in the command's own transaction with the IDs of the Boards it touched. Postgres delivers notifications only when the transaction commits, so a rolled-back or retried attempt announces nothing. Each replica `LISTEN`s on one dedicated connection and signals its own subscribers. If that connection drops, the replica reconnects and signals every subscriber, because it may have missed changes. The payload holds only IDs and is split to stay under Postgres's 8 KB limit.
- **Access ending.** Before every event, and on a 30-second heartbeat, the stream checks that the token is still current and that the Member can still see the Board. If either check fails, it sends `accessEnded` and closes. These checks do not count as use of the token, so a stream left open does not keep an idle Session alive.
- **Clients** read the stream with `fetch`, because `EventSource` cannot send the `Authorization` header (ADR 0008).

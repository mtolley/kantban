# Flow rules signal, they never block

Dependencies and WIP Limits never stop a Member from moving a Work Item. An unfinished Dependency or an exceeded WIP Limit is flagged on the Board, recorded (a Breach, for WIP Limits) and shown in flow metrics. We chose this over hard enforcement, which Kanban purists would expect, because kantban targets enterprises with thousands of teams. There, hard blocks get switched off or routed around on day one, and the portfolio manager loses the signal entirely. A recorded, visible breach is more useful to them than a refused move.

## Considered Options

- **Hard WIP Limits and blocking Dependencies.** Rejected: high friction, likely to be disabled, and the evidence of overload disappears when it is.
- **Configurable per Board (hard or soft).** Rejected for now: it doubles the rules and makes metrics incomparable across Boards. Could be revisited.

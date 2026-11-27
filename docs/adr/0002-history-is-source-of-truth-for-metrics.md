# History is the source of truth for audit and flow metrics

Every change to an Organization, Work Item, Board or Grant is recorded as a permanent, unalterable History entry: who, what, when, and from what to what. That one History serves both the enterprise audit log and every flow metric (Throughput, Cycle Time, Work Item Age, Breaches, Reopens). We chose a single History over a separate audit log plus metric counters for three reasons. Metrics such as Cycle Time-with-Reopens can only be computed from transitions, not from current state. An enterprise auditor and a portfolio manager should never see two different versions of the past. And metrics can be redefined later and recomputed from History. History is never pruned during the prototype.

## Storage

History is stored alongside ordinary current-state tables, not instead of them. Every change updates the current state and appends its History entry in the same database transaction, so they can never disagree. We rejected full event sourcing (History as the only stored truth, with current state rebuilt from it). It would add event versioning, projection rebuilds and eventual consistency on Boards that people drag Work Items around, and it would buy nothing this ADR needs. We rejected database triggers because they cannot record who made a change or why.

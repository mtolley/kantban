# kantban prototype: domain rules

Behavioural rules agreed during domain modeling. Terms are defined in [GLOSSARY.md](../GLOSSARY.md); significant trade-offs are recorded in [docs/adr](./adr).

## Audience

The primary user is the portfolio manager, looking at flow across many teams in a matrix enterprise. The product is self-hosted, one install per enterprise, written in TypeScript end to end.

## Organizations and rights

- An install has one Root Organization; every other Organization has exactly one parent.
- A Grant on an Organization covers it and all its descendants, never its parent or siblings.
- A Member can hold Grants on any number of Organizations.
- Making a Grant requires a Delegable Grant, and can only give the granter's own Role or a lower one, within the granter's scope.
- Revoking a Grant never revokes the Grants its holder made. History records who made each Grant.
- Revoking a Grant takes the same authority as making it: a Delegable Grant covering its Organization at the same Role or higher.
- Creating a sub-Organization requires Organization Administrator on its parent. Moving an Organization requires Organization Administrator (Delegable not needed) over both the old and new parent. Nobody, not even a System Administrator, can move the Root Organization or move an Organization beneath its own descendant.
- Viewing: a Grant lets a Member see the Boards of that Organization and its descendants. That is **full** visibility of its Work Items. Anyone with full visibility of a Work Item also has **summary** visibility (title, State, flow metrics) of all its ancestors and all its descendants, at any depth and wherever they live, but not of the other children of those ancestors. Archived Work Items follow the same rules.

## Work and flow

- Every Organization has a name, which an Organization Administrator over it can change; names need not be unique. The Root Organization is named when kantban is installed.
- Levels come from the Level Scheme of the nearest ancestor Organization that defines one, and descendants cannot change them. Defining a Level Scheme takes Organization Administrator, and is refused where an Organization above or below already defines one. Each Level has a stable identity and a display name that can be changed at any time.
- A Work Item's parent must be at the next Level up in the same Level Scheme, and may be in any Organization.
- Derived State of a Work Item with children: Done if all children are Done; In Progress if any child is In Progress or Done; otherwise Not Started. Adding a child to a Done parent Reopens it.
- Work Items without children are moved by hand. Archived children are ignored: a Work Item whose children are all Archived is moved by hand again, from wherever it is.
- When a Work Item's derived State changes, it moves to the first Column on its Board mapped to the new State. It can be dragged by hand between Columns of its current State, but never into a Column of a different State.
- Moving, adding, re-parenting and archiving Work Items requires Contributor on the Board's Organization; moving a Work Item to another Board requires it on both Boards' Organizations. Giving a Work Item a parent also requires at least Viewer on the parent's Organization. The domain checks all of this itself.
- Each Board shows exactly one Level and belongs to exactly one Organization. An Organization may have many Boards.
- Within a Column, Work Items are ordered by hand; the top item is the next to pull. A Contributor can drop a Work Item before any other in the Column, or at the bottom. A Work Item that arrives without a chosen spot (added, moved, derived, handed over, or relocated by a Column removal) goes to the bottom. Reordering is recorded in History but is not flow, so it never affects metrics.
- WIP Limits apply per Column and optionally per Board. They are soft: exceeding one is allowed and recorded as a Breach (ADR 0001).
- A Work Item has a title and an optional description; edits are recorded in History. Custom fields are out of scope for the prototype.
- A Dependency can link any two Work Items the creator can see. It shows on both Boards and rolls up to the dependent item's ancestors. It never blocks (ADR 0001). Creating or removing one requires Contributor on the dependent Work Item's Organization and visibility of the other. A Dependency is open until the Work Item it depends on is Done, and opens again if that Work Item Reopens. Cycles are refused.
- Owners are informational only: no per-Member WIP Limits and no effect on rights.

## Boards

- Creating and configuring Boards requires Board Manager on the Board's Organization.
- A Board's Organization and Level are fixed when it is created. The Level must belong to the Level Scheme that applies to that Organization. To restructure, create a new Board and move Work Items across.
- Every Board always has at least one Column for each State, so a derived State can always be shown.
- Columns can be added, renamed and reordered at any time. A Column's State can be changed only while it is empty.
- Removing a Column moves its Work Items to a chosen Column of the same State, recording each move. Removing the last Column for a State is refused.
- A Column WIP Limit counts every unarchived Work Item in that Column. A Board WIP Limit counts the Board's Work Items that are In Progress.
- A Breach is recorded when a count first goes over its WIP Limit, whatever caused it: a move, a derived move, an addition, a hand-over, or a limit being lowered. Another Breach is recorded only after the count has dropped back to the limit or below.

## Metrics

Shown at every Level, computed from History (ADR 0002): Throughput, Cycle Time, Work Item Age, WIP, Breaches, Reopens, and open Dependencies (how many, and how long each has been open) for a Work Item and its descendants, and for a Board.

- A Work Item counts toward Throughput once, in the period of its last entry into Done, consistent with Cycle Time. A later Reopen therefore changes earlier periods' Throughput.
- Periods are given as exact instants; time zones are the caller's concern.

## Change over time

- **Moving an Organization**: allowed for a System Administrator or for someone who is Organization Administrator over both the old and new parent. Inherited Grants follow the new position automatically. Refused if the Level Scheme that applies to the moved Organization would change while any Work Item on its Boards (or its descendants' Boards) has a parent or child outside the moved subtree.
- **Editing a Level Scheme**: a Level's display name can be changed at any time, and Levels can be added at the top or bottom. Inserting, removing or reordering Levels that are in use is not allowed.
- **Re-parenting a Work Item**: allowed within its Level Scheme. The derived States of both the old and new parents update.
- **Moving a Work Item to another Board**: allowed between Boards at the same Level. It lands in the first Column mapped to its current State and keeps its History.
- **Archiving**: nothing is deleted. Archived items are hidden and excluded from all metrics, past ones included. Archiving a parent detaches its children rather than archiving them.
- **Leavers**: disabling a Local Account offboards its Member: their Grants are revoked and they are removed as Owner from Work Items that are not Done. A System Administrator can also offboard any Member by hand. A Member disabled in the identity provider loses their Session within the hour and cannot sign in again, but is not offboarded automatically and keeps any Personal Access Tokens until then (ADR 0010). When kantban itself makes a change it is recorded as the actor (`system`).

## Out of scope for the prototype

AI agents as participants, Classes of Service, Flow Efficiency, provisioning sync from the identity provider, SAML, MFA, legal purge of History, and custom Roles.

## Sign-in

- Login Mode is set install-wide by a System Administrator (ADR 0005).
- In Local Login Mode, creating a Local Account means making its first Grant, so it requires a Delegable Grant and follows the usual Grant rules.
- A Local Account can be reset or disabled only by a System Administrator, or by someone whose Delegable Grants cover every Organization where that account holds a Grant, at the same Role or higher.
- Only a System Administrator can reset a System Administrator's Local Account, or a Local Account that holds no Grants.
- In OIDC Login Mode, only System Administrators' Local Accounts work. Switching from Local to OIDC offers a one-time migration that matches Local Accounts to OIDC identities by email; the System Administrator supplies each username's email (ADR 0010).
- In OIDC Login Mode a Grant can be made to an email address; whoever signs in with that verified email holds it.
- A Local Account has a unique, case-insensitive username (letters, digits, `.`, `_`, `-`). The only password rule is that it cannot be empty.
- After three failed sign-ins for the same username from the same address, further attempts from that address are refused for 30 minutes. A failed sign-in never reveals whether the username exists. Sign-ins and failures are kept in a sign-in log, separate from History.
- Disabling a Local Account offboards its Member. Whoever may reset an account may disable it, except their own, and the last System Administrator with a working Local Account cannot be disabled.
- Changing your own password ends your other Sessions; resetting or disabling an account ends all of its Sessions. Wrong current passwords count towards the same lockout as sign-in.
- A Grant's role must be one of the four Roles.
- No MFA in the prototype.

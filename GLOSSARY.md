# kantban

Kanban for large, matrix-organized enterprises: flow of work across thousands of teams and up through portfolio levels.

## Organization & administration

**Organization**:
A node in the enterprise's single-parent hierarchy (e.g. Medical, or MRI within Medical) that scopes administration and rights; a team is simply a small, usually leaf, Organization.
_Avoid_: Tenant, Workspace, Business Unit, Department, Team

**Root Organization**:
The single Organization at the top of an install's hierarchy, representing the enterprise itself.
_Avoid_: Tenant, Company

**System Administrator**:
One of a handful of install-wide administrators who sit outside the Organization hierarchy, configure the install (identity provider, audit export) and can do anything in any Organization.
_Avoid_: Super-admin, Root, Organization Administrator of the Root Organization

**Role**:
A fixed, named bundle of rights; the Roles in ascending order are Viewer, Contributor, Board Manager and Organization Administrator.
_Avoid_: Permission set, Profile

**Viewer**:
A Role that can see Boards and Work Items.

**Contributor**:
A Role that can also create and move Work Items.

**Board Manager**:
A Role that can also create Boards and configure their Columns and WIP Limits.

**Organization Administrator**:
A Role that can also create sub-Organizations and define a Level Scheme.
_Avoid_: Org Owner, Admin (unqualified)

**Grant**:
The assignment of a Role to a Member on one Organization, covering that Organization and all its descendants; it belongs to the Organization, not to whoever made it.
_Avoid_: Blessing, Assignment, Delegation

**Delegable**:
A property of a Grant allowing its holder to make Grants of the same or a lower Role within its scope; without it, a Member cannot make Grants at all.
_Avoid_: Admin option, Grant option

**Member**:
A person who holds at least one Grant; holding a Grant on an Organization is what it means to belong to it.
_Avoid_: User, Resource, Assignee

## Sign-in

**Login Mode**:
The install-wide choice of how Members sign in: Local or OIDC.
_Avoid_: Auth mode, SSO toggle

**Local Account**:
A username-and-password login managed by kantban itself; in OIDC Login Mode only System Administrators' Local Accounts can be used.
_Avoid_: Internal user, Native account, Password user

**Session**:
A Member's signed-in use of the web app, ending when they sign out, when it expires, or when they are offboarded.
_Avoid_: Login, Cookie

**Personal Access Token**:
A secret that lets an integration act as the Member who created it, until it expires or is revoked.
_Avoid_: API key, Service account, Bot token

## Flow

**Level**:
One tier of a Level Scheme, from portfolio down to team operations; each Level carries a display name such as "Initiative" or "Story".
_Avoid_: Flight Level, Tier

**Level Scheme**:
The ordered set of Levels defined on one Organization and shared by all its descendants; Work Items roll up only within one Level Scheme.
_Avoid_: Hierarchy config, Taxonomy

**Work Item**:
A unit of work at a Level; its parent and children may belong to other Organizations, and once it has children its State is derived from theirs, never set by hand.
_Avoid_: Card, Ticket, Initiative, Epic, Story (these are display names of Levels, not concepts)

**Board**:
A view of the flow of Work Items at exactly one Level, owned by exactly one Organization.
_Avoid_: Kanban, Project, Backlog

**Column**:
A Board-specific step in the flow, mapped to exactly one State.
_Avoid_: Lane, Stage, Status

**State**:
One of three fixed values that every Column maps to: Not Started, In Progress, or Done; the common language for roll-up across Boards.
_Avoid_: Status, Stage, Phase

**WIP Limit**:
A soft cap on how many Work Items may be in a Column or on a Board at once; exceeding it is allowed but recorded as a Breach.
_Avoid_: Capacity, Quota

**Breach**:
A recorded occasion of a WIP Limit being exceeded.

**Owner**:
A Member working on a Work Item; a Work Item may have any number of Owners, and ownership grants no rights.
_Avoid_: Assignee, Responsible

**Dependency**:
A flag that one Work Item needs another to finish first; it may cross Organizations, Levels and Level Schemes, and it signals risk without ever preventing work from being pulled.
_Avoid_: Blocker, Link

**Open Dependency**:
A Dependency whose depended-on Work Item is not Done.
_Avoid_: Active, Unresolved, Blocking

**Archived**:
The condition of a Work Item, Board or Organization that is hidden from Boards and excluded from all metrics, past ones included, but kept in History; nothing in kantban is ever deleted.
_Avoid_: Deleted, Closed, Removed

**System**:
The actor recorded in History for changes kantban makes itself, such as offboarding a leaver detected at sign-in.
_Avoid_: Bot, Automation, Admin

**History**:
The permanent, unalterable record of every change to Organizations, Work Items, Boards and Grants: who, what, when, and from what to what.
_Avoid_: Changelog, Activity feed, Event log

## Flow metrics

**Throughput**:
The number of Work Items reaching Done in a period.

**Cycle Time**:
The time from a Work Item's first entry into In Progress to its last entry into Done.
_Avoid_: Lead Time (a different measure), Duration

**Work Item Age**:
How long an unfinished Work Item has been In Progress so far.
_Avoid_: Ageing, Elapsed time

**Reopen**:
A Work Item leaving Done for another State, whether moved by hand or because a new child was added.
_Avoid_: Regression, Bounce

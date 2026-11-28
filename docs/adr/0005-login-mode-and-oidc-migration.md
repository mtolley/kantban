# One Login Mode per install, with a one-time migration from Local to OIDC

An install has a single Login Mode, Local or OIDC, rather than independent switches for each login method. In OIDC Login Mode, only System Administrators' Local Accounts can be used: they are the way in when the identity provider is down or misconfigured. Every other Local Account is disabled, and no new ones can be created. Each Member has exactly one login method. The one exception is a one-time migration, run by a System Administrator when an install switches from Local to OIDC. It matches Local Accounts to OIDC identities by email (the System Administrator supplies each username's email, ADR 0010) and carries their Grants, Ownership and History across, so months of evaluation History survive the switch to SSO. Unmatched Local Accounts stay disabled.

## Consequences

- With no MFA, System Administrators' Local Account passwords are the only route into an OIDC install that bypasses the identity provider. Revisit before production installs.
- A Local Account can be reset or disabled only by a System Administrator, or by someone whose Delegable Grants cover every Organization where that account holds a Grant, at the same Role or higher. Otherwise a lower-scoped administrator could take over a higher-scoped one.

# The server is the OIDC client, and a refused refresh ends a Session but never revokes Grants

In OIDC Login Mode (ADR 0005) the server, not the browser, is the OpenID Connect client. It uses the authorization code flow with PKCE and a client secret. When someone has authenticated, the server issues one of its own Sessions (ADR 0008), so the web app and the API work the same in both Login Modes and no identity-provider token ever reaches the browser. The server keeps what it must remember between starting and finishing a sign-in in Postgres, so any replica can finish it. The web app keeps the `state` it was given and checks it on return, which ties the sign-in to the browser that began it without a cookie.

A System Administrator sets the identity provider (issuer, client, secret, redirect address, scopes) and the Login Mode through the API. Both are stored in the database, with the client secret in plain text: the database already holds everything the secret protects.

## Who someone is

- A Member is known to the identity provider by its subject, once they have signed in. Until then they may be known only by email: a Grant can be made to an email address, and the one-time migration records an email for each Local Account it matches.
- At sign-in, a known subject is that Member. Otherwise an email the identity provider marks as verified claims the identity waiting for that email. Otherwise the person is new: they get a Session but hold no Grants.
- An unverified email claims nothing and is not recorded, so nobody can sign in under someone else's address and wait for a Grant to be made to it.
- Local Accounts have usernames, not emails, and a username cannot contain `@`. So the migration takes a map from username to email, supplied by the System Administrator. A matched Member keeps their identity, so their Grants, Ownership and History carry over with nothing rewritten.
- In OIDC Login Mode, Local Accounts other than System Administrators' cannot sign in and none can be created. They are refused by Login Mode rather than marked disabled, so nobody is offboarded by the switch.

## Leavers

The spec asks that a Member disabled in the identity provider be detected and offboarded. OpenID Connect has no signal for "this person has been disabled". The nearest is a refused refresh: once an hour, on use, the server refreshes the sign-in behind each OIDC Session, and if the identity provider refuses, the Session ends.

We do not offboard on that signal. Identity providers also refuse a refresh when their own session has timed out or the refresh token has expired, and offboarding revokes Grants and removes Ownership, which cannot be undone automatically. So a disabled Member loses their Sessions and open Board streams within the hour and cannot sign in again, while their Grants stay until a System Administrator offboards them. Their Personal Access Tokens are not tied to the identity provider and keep working until they expire, are revoked, or the Member is offboarded: offboarding a leaver promptly is therefore still a System Administrator's job. Reliable automatic offboarding needs provisioning sync (SCIM), which is out of scope.

Consequences:

- A Session whose identity provider issues no refresh token is never re-confirmed and lasts until it expires (7 days at most, 12 hours idle).
- If the identity provider cannot be reached, the check is skipped: an outage signs nobody out.
- Only one request per Session asks at a time, so a provider that rotates refresh tokens never sees one used twice.
- Pointing the install at a different identity provider signs out everyone the old one signed in, and matches everyone afresh by email.
- The migration can be run again after a return to Local Login Mode. Members already matched keep their email unless a new one is given.

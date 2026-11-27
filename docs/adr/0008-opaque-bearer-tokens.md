# Signing in yields an opaque bearer token: no cookies, no JWTs

Every authenticated request carries `Authorization: Bearer <token>`, where the token is 256 random bits that kantban stores only as a SHA-256 hash. The same mechanism serves the web app's Sessions and integrations' Personal Access Tokens; only their lifetimes differ.

We use no cookies. A browser attaches cookies to every request automatically, including forged cross-site ones, and we do not want any state-changing operation to be authorised that way. A header the web app sets explicitly is never sent by a forged request. The web app keeps its token in `sessionStorage` (per tab, survives a refresh, cleared when the tab closes), so cross-site scripting becomes the main risk to a token; a strict Content-Security-Policy mitigates it. Because the browser's `EventSource` cannot send headers, the web app reads Server-Sent Events with `fetch`.

We use no JWTs. kantban must end a Session at once when a Member signs out, goes idle, or is offboarded. A JWT cannot be revoked before it expires without a server-side denylist or stateful refresh tokens, which removes its one advantage, and it would add signing keys that every install must generate, protect and rotate. With one database behind every replica, a hashed-token lookup is simpler and revocable.

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

type Person = { email?: string; emailVerified?: boolean; name?: string; disabled?: boolean };

/**
 * A small OpenID Connect identity provider for tests: discovery, keys and a token endpoint over real HTTP.
 * `signIn` stands in for the person authenticating in their browser and being redirected back.
 */
export async function identityProvider(clientId = "kantban", clientSecret = "s3cret") {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const people = new Map<string, Person>();
  const codes = new Map<string, { subject: string; nonce: string; challenge: string; redirectUri: string }>();
  const refreshTokens = new Map<string, string>();
  /** What the next ID token gets wrong, for tests of validation. */
  const faults: { audience?: string; nonce?: string } = {};
  let issuer = "";

  const tokensFor = async (subject: string, nonce?: string) => {
    const person = people.get(subject)!;
    const idToken = await new SignJWT({
      ...(nonce === undefined ? {} : { nonce: faults.nonce ?? nonce }),
      ...(person.email === undefined ? {} : { email: person.email, email_verified: person.emailVerified ?? true }),
      ...(person.name === undefined ? {} : { name: person.name }),
    })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(issuer)
      .setAudience(faults.audience ?? clientId)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    const refreshToken = randomBytes(16).toString("hex");
    refreshTokens.set(refreshToken, subject);
    return { access_token: "unused", token_type: "Bearer", id_token: idToken, refresh_token: refreshToken };
  };

  const server = createServer((request, response) => {
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const url = new URL(request.url ?? "/", issuer);
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
    }
    if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
    if (url.pathname === "/token" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        void (async () => {
          const form = new URLSearchParams(body);
          const basic = Buffer.from((request.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
          if (basic !== `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`) return json(401, { error: "invalid_client" });
          if (form.get("grant_type") === "authorization_code") {
            const issued = codes.get(form.get("code") ?? "");
            codes.delete(form.get("code") ?? "");
            const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
            if (issued === undefined || issued.challenge !== challenge || issued.redirectUri !== form.get("redirect_uri")) return json(400, { error: "invalid_grant" });
            return json(200, await tokensFor(issued.subject, issued.nonce));
          }
          if (form.get("grant_type") === "refresh_token") {
            const subject = refreshTokens.get(form.get("refresh_token") ?? "");
            refreshTokens.delete(form.get("refresh_token") ?? "");
            if (subject === undefined || people.get(subject)?.disabled === true) return json(400, { error: "invalid_grant" });
            return json(200, await tokensFor(subject));
          }
          return json(400, { error: "unsupported_grant_type" });
        })();
      });
      return;
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    clientId,
    clientSecret,
    faults,
    /** Registers a person at the identity provider, or changes what it knows of them. */
    person(subject: string, person: Person) {
      people.set(subject, { ...people.get(subject), ...person });
    },
    /** The person signs in at the authorization URL kantban gave, and is sent back with a code. */
    signIn(authorizationUrl: string, subject: string): { code: string; state: string } {
      const url = new URL(authorizationUrl);
      const get = (name: string) => url.searchParams.get(name) ?? "";
      if (url.origin !== issuer || get("client_id") !== clientId || get("response_type") !== "code" || get("code_challenge_method") !== "S256") {
        throw new Error(`Not a sign-in this identity provider would accept: ${authorizationUrl}`);
      }
      if (!get("scope").split(" ").includes("openid")) throw new Error("The openid scope is missing");
      const code = randomBytes(16).toString("hex");
      codes.set(code, { subject, nonce: get("nonce"), challenge: get("code_challenge"), redirectUri: get("redirect_uri") });
      return { code, state: get("state") };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

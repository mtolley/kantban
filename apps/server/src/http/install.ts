import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import { appendHistory } from "../db/store.ts";
import { readInstall } from "../install.ts";
import { discover } from "../oidc.ts";
import { problem, noContent, signedInAsSystemAdministrator, text, type Context } from "./context.ts";

const DEFAULT_SCOPES = "openid email profile";

/** The install's Login Mode and identity provider (ADR 0005, ADR 0010): a System Administrator's business. */
export const installRoutes =
  (context: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const { db, now } = context;

    app.get(
      "/v1/login-mode",
      { schema: { summary: "How Members sign in to this install; needs no Session", response: { 200: z.object({ mode: z.enum(["local", "oidc"]), evaluation: z.boolean() }) } } },
      // `evaluation` is true on the embedded database: an install to try kantban with, not to rely on.
      async () => ({ mode: (await readInstall(db)).loginMode, evaluation: context.evaluation === true }),
    );

    app.get(
      "/v1/install",
      {
        schema: {
          summary: "The install's Login Mode and identity provider, without its secret",
          response: {
            200: z.object({
              loginMode: z.enum(["local", "oidc"]),
              identityProvider: z.object({ issuer: z.string(), clientId: z.string(), redirectUri: z.string(), scopes: z.string() }).nullable(),
            }),
            401: problem,
            403: problem,
          },
        },
      },
      async (request, reply) => {
        if ((await signedInAsSystemAdministrator(context, request, reply)) === undefined) return reply;
        const { loginMode, identityProvider } = await readInstall(db);
        if (identityProvider === null) return { loginMode, identityProvider };
        const { issuer, clientId, redirectUri, scopes } = identityProvider;
        return { loginMode, identityProvider: { issuer, clientId, redirectUri, scopes } };
      },
    );

    app.put(
      "/v1/install/identity-provider",
      {
        schema: {
          summary: "Set the OpenID Connect identity provider; it is asked to describe itself before the settings are kept",
          description: "redirectUri is where the identity provider sends people back: this install's web address followed by /sign-in/callback. It must be registered at the identity provider.",
          body: z
            .object({ issuer: z.url(), clientId: text, clientSecret: text, redirectUri: z.url(), scopes: text.default(DEFAULT_SCOPES) })
            .strict(),
          response: { 204: noContent, 401: problem, 403: problem, 422: problem },
        },
      },
      async (request, reply) => {
        const actor = await signedInAsSystemAdministrator(context, request, reply);
        if (actor === undefined) return reply;
        const settings = request.body;
        if (!settings.scopes.split(/\s+/).includes("openid")) return reply.code(422).send({ error: "The scopes must include openid", refusal: "invalid" });
        try {
          await discover(settings.issuer, { fresh: true });
        } catch (error) {
          return reply.code(422).send({ error: `That identity provider could not be used: ${error instanceof Error ? error.message : "it did not answer"}`, refusal: "invalid" });
        }
        await db.transaction().execute(async (tx) => {
          const before = (await readInstall(tx)).identityProvider;
          // Subjects mean nothing to a different identity provider: everyone is matched afresh, by email.
          if (before !== null && before.issuer !== settings.issuer) {
            await tx.updateTable("oidc_identities").set({ subject: null }).execute();
            // And whoever the old identity provider signed in is signed out.
            await tx.deleteFrom("tokens").where("idp_checked_at", "is not", null).execute();
          }
          await tx.updateTable("install").set({ identity_provider: JSON.stringify(settings) }).execute();
          await appendHistory(tx, [{ at: now(), actor, kind: "identityProviderSet", issuer: settings.issuer, clientId: settings.clientId }]);
        });
        return reply.code(204).send(null);
      },
    );

    app.put(
      "/v1/install/login-mode",
      {
        schema: {
          summary: "Change the Login Mode; switching to OIDC migrates Local Accounts matched to an email",
          description:
            "Switching to OIDC matches each Local Account (other than System Administrators') to the email given for its username in `emails`. " +
            "A matched Member keeps their identity, so their Grants, Ownership and History carry over when " +
            "they sign in through the identity provider with that email. Unmatched Local Accounts can no longer sign in.",
          body: z.object({ mode: z.enum(["local", "oidc"]), emails: z.record(z.string(), z.email()).optional() }).strict(),
          response: {
            200: z.object({
              mode: z.enum(["local", "oidc"]),
              migrated: z.array(z.object({ username: z.string(), email: z.string() })),
              unmatched: z.array(z.string()),
            }),
            401: problem,
            403: problem,
            409: problem,
          },
        },
      },
      async (request, reply) => {
        const actor = await signedInAsSystemAdministrator(context, request, reply);
        if (actor === undefined) return reply;
        const { mode } = request.body;
        const emails = new Map(Object.entries(request.body.emails ?? {}).map(([username, email]) => [username.toLowerCase(), email.toLowerCase()]));
        const at = now();
        const outcome = await db.transaction().execute(async (tx) => {
          const install = await readInstall(tx);
          if (install.loginMode === mode) return { mode, migrated: [], unmatched: [] };
          if (mode === "local") {
            // Whoever signed in through the identity provider is signed out; Local Accounts work again.
            await tx.deleteFrom("tokens").where("idp_checked_at", "is not", null).execute();
            // Someone with no Local Account has no way in now, so their Personal Access Tokens go too.
            await tx
              .deleteFrom("tokens")
              .where("member_id", "in", tx.selectFrom("oidc_identities").select("member_id"))
              .where("member_id", "not in", tx.selectFrom("local_accounts").select("member_id"))
              .execute();
            await tx.updateTable("install").set({ login_mode: "local" }).execute();
            await appendHistory(tx, [{ at, actor, kind: "loginModeChanged", from: "oidc", to: "local" }]);
            return { mode, migrated: [], unmatched: [] };
          }
          if (install.identityProvider === null) return "no identity provider" as const;

          const accounts = await tx
            .selectFrom("local_accounts")
            .select(["member_id", "username"])
            .where("disabled", "=", false)
            .where("member_id", "not in", tx.selectFrom("system_administrators").select("member_id"))
            .orderBy(sql`lower(username)`)
            .execute();
          const identities = await tx.selectFrom("oidc_identities").select(["member_id", "email"]).execute();
          const holderOf = new Map(identities.flatMap((i) => (i.email === null ? [] : [[i.email.toLowerCase(), i.member_id] as const])));
          const emailOf = new Map(identities.map((i) => [i.member_id, i.email]));
          const migrated: { username: string; email: string; memberId: string }[] = [];
          const unmatched: { username: string; memberId: string }[] = [];
          for (const account of accounts) {
            // Matched by an earlier migration: they keep that email unless a new one is given for them.
            const already = emailOf.get(account.member_id);
            const email = emails.get(account.username.toLowerCase()) ?? already ?? undefined;
            const holder = email === undefined ? undefined : holderOf.get(email);
            if (email === undefined || (holder !== undefined && holder !== account.member_id)) {
              unmatched.push({ username: account.username, memberId: account.member_id });
              continue;
            }
            holderOf.set(email, account.member_id);
            // The same Member, now known by email: nothing that refers to them needs to change. A corrected
            // email is matched afresh at their next sign-in.
            if (!emailOf.has(account.member_id)) {
              await tx.insertInto("oidc_identities").values({ member_id: account.member_id, subject: null, email, name: null }).execute();
            } else if (already !== email) {
              await tx.updateTable("oidc_identities").set({ email, subject: null }).where("member_id", "=", account.member_id).execute();
            }
            migrated.push({ username: account.username, email, memberId: account.member_id });
          }
          // Everyone but System Administrators signs in afresh, through the identity provider.
          await tx.deleteFrom("tokens").where("kind", "=", "session").where("member_id", "not in", tx.selectFrom("system_administrators").select("member_id")).execute();
          if (unmatched.length > 0) await tx.deleteFrom("tokens").where("member_id", "in", unmatched.map((u) => u.memberId)).execute();
          await tx.updateTable("install").set({ login_mode: "oidc" }).execute();
          await appendHistory(tx, [
            { at, actor, kind: "loginModeChanged", from: "local", to: "oidc" },
            ...migrated.map((m) => ({ at, actor, kind: "memberMigratedToOidc" as const, memberId: m.memberId, username: m.username, email: m.email })),
          ]);
          return { mode, migrated: migrated.map(({ username, email }) => ({ username, email })), unmatched: unmatched.map((u) => u.username) };
        });
        if (outcome === "no identity provider") return reply.code(409).send({ error: "Set the identity provider before switching to OIDC Login Mode", refusal: "conflict" });
        return outcome;
      },
    );
  };

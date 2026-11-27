import { conflict, invalid, notFound, type Refusal, type RefusalKind } from "./refusal.ts";
export type OrganizationId = string;
export type MemberId = string;
export type GrantId = string;


/** Usernames use only letters, digits, dots, underscores and hyphens. */
export const isValidUsername = (username: string): boolean => /^[A-Za-z0-9._-]+$/.test(username);

/** The actor recorded for changes kantban makes itself; never a Member. */
export const SYSTEM: MemberId = "system";

export type Role = "Viewer" | "Contributor" | "Board Manager" | "Organization Administrator";

export type Rights = {
  organizations: { id: OrganizationId; parentId: OrganizationId | null; name: string }[];
  grants: {
    id: GrantId;
    memberId: MemberId;
    organizationId: OrganizationId;
    role: Role;
    delegable: boolean;
  }[];
  systemAdministrators: MemberId[];
  /** Local Accounts: their passwords are the server's concern and never appear here. */
  accounts: { memberId: MemberId; username: string; disabled: boolean }[];
};

export type Request =
  | { kind: "view"; organizationId: OrganizationId }
  | { kind: "contribute"; organizationId: OrganizationId }
  | { kind: "manageBoards"; organizationId: OrganizationId }
  /** Organization Administrator over an Organization: renaming it, defining its Level Scheme. */
  | { kind: "administer"; organizationId: OrganizationId }
  | { kind: "grant"; memberId: MemberId; organizationId: OrganizationId; role: Role; delegable: boolean }
  | { kind: "revoke"; grantId: GrantId }
  | { kind: "createOrganization"; parentId: OrganizationId }
  | { kind: "moveOrganization"; organizationId: OrganizationId; newParentId: OrganizationId }
  | { kind: "resetLocalAccount"; memberId: MemberId };

export type RightsCommand =
  | {
      kind: "createLocalAccount";
      memberId: MemberId;
      username: string;
      /** Creating a Local Account means making its first Grant. */
      grantId: GrantId;
      organizationId: OrganizationId;
      role: Role;
      delegable: boolean;
    }
  | Extract<Request, { kind: "resetLocalAccount" }>
  | (Extract<Request, { kind: "grant" }> & { grantId: GrantId })
  | Extract<Request, { kind: "revoke" }>
  | (Extract<Request, { kind: "createOrganization" }> & { organizationId: OrganizationId; name: string })
  | { kind: "renameOrganization"; organizationId: OrganizationId; name: string }
  | Extract<Request, { kind: "moveOrganization" }>;

export type RightsOutcome = { ok: true; rights: Rights } | Refusal;

export type Decision = { allowed: true } | { allowed: false; reason: string; refusal: RefusalKind };

/** Roles in ascending order: each includes the rights of those before it. */
const ROLE_ORDER: readonly Role[] = ["Viewer", "Contributor", "Board Manager", "Organization Administrator"];

/**
 * What the actor's Grants must satisfy for a request to be allowed.
 * Each Requirement must be met by a single Grant, so scope and Role can never be combined across Grants.
 */
type Requirement = { organizationId: OrganizationId; role: Role; delegable: boolean };

const administer = (organizationId: OrganizationId): Requirement => ({
  organizationId,
  role: "Organization Administrator",
  delegable: false,
});

type Requirements =
  | Requirement[]
  /** Nobody may do this, not even a System Administrator. */
  | { refused: string; refusal: RefusalKind }
  /** Only a System Administrator may do this. */
  | { systemAdministratorsOnly: string };

function requirementsFor(rights: Rights, request: Request): Requirements {
  switch (request.kind) {
    case "view":
      return [{ organizationId: request.organizationId, role: "Viewer", delegable: false }];
    case "contribute":
      return [{ organizationId: request.organizationId, role: "Contributor", delegable: false }];
    case "manageBoards":
      return [{ organizationId: request.organizationId, role: "Board Manager", delegable: false }];
    case "administer":
      return [administer(request.organizationId)];
    case "grant":
      // No escalation: you can only Grant a Role you hold, within your scope, and only if Delegable.
      return [{ organizationId: request.organizationId, role: request.role, delegable: true }];
    case "revoke": {
      // Revoking a Grant takes the same authority as making it.
      const grant = rights.grants.find((g) => g.id === request.grantId);
      if (!grant) return { refused: "No such Grant", refusal: "notFound" };
      return [{ organizationId: grant.organizationId, role: grant.role, delegable: true }];
    }
    case "createOrganization":
      return [administer(request.parentId)];
    case "moveOrganization": {
      const oldParentId = parentOf(rights, request.organizationId);
      if (oldParentId === null) return { refused: "The Root Organization cannot be moved", refusal: "invalid" };
      if (isWithin(rights, request.newParentId, request.organizationId)) {
        return { refused: "An Organization cannot be moved beneath itself or its descendants", refusal: "invalid" };
      }
      return [administer(oldParentId), administer(request.newParentId)];
    }
    case "resetLocalAccount": {
      // Whoever resets an account can sign in as its owner, so they must already hold
      // authority over every Grant that account holds (ADR 0005).
      if (rights.systemAdministrators.includes(request.memberId)) {
        return { systemAdministratorsOnly: "Only a System Administrator can reset a System Administrator's account" };
      }
      const held = rights.grants.filter((g) => g.memberId === request.memberId);
      if (held.length === 0) {
        return { systemAdministratorsOnly: "Only a System Administrator can reset an account that holds no Grants" };
      }
      return held.map((g) => ({ organizationId: g.organizationId, role: g.role, delegable: true }));
    }
  }
}

export function permits(rights: Rights, actor: MemberId, request: Request): Decision {
  const requirements = requirementsFor(rights, request);
  if ("refused" in requirements) return { allowed: false, reason: requirements.refused, refusal: requirements.refusal };
  if (rights.systemAdministrators.includes(actor)) return { allowed: true };
  if ("systemAdministratorsOnly" in requirements) {
    return { allowed: false, reason: requirements.systemAdministratorsOnly, refusal: "forbidden" };
  }
  const unmet = requirements.find(
    (required) =>
      !rights.grants.some(
        (grant) =>
          grant.memberId === actor &&
          atLeast(grant.role, required.role) &&
          (grant.delegable || !required.delegable) &&
          isWithin(rights, required.organizationId, grant.organizationId),
      ),
  );
  return unmet === undefined
    ? { allowed: true }
    : {
        allowed: false,
        reason: `Requires ${unmet.delegable ? "a Delegable " : ""}${unmet.role} Grant covering ${unmet.organizationId}`,
        refusal: "forbidden",
      };
}

function parentOf(rights: Rights, organizationId: OrganizationId): OrganizationId | null {
  return rights.organizations.find((o) => o.id === organizationId)?.parentId ?? null;
}

function atLeast(role: Role, required: Role): boolean {
  // An unknown role satisfies nothing and is satisfied by nothing.
  const [held, needed] = [ROLE_ORDER.indexOf(role), ROLE_ORDER.indexOf(required)];
  return held !== -1 && needed !== -1 && held >= needed;
}

/** True when `organizationId` is `scopeId` or one of its descendants. */
export function isWithin(rights: Rights, organizationId: OrganizationId, scopeId: OrganizationId): boolean {
  let current: OrganizationId | null = organizationId;
  while (current !== null) {
    if (current === scopeId) return true;
    current = parentOf(rights, current);
  }
  return false;
}

/** Why a command would corrupt the Rights, whoever issues it; undefined if it would not. */
function integrityViolation(rights: Rights, command: RightsCommand): Refusal | undefined {
  const organizationExists = (id: OrganizationId) => rights.organizations.some((o) => o.id === id);
  switch (command.kind) {
    case "grant":
      if (!organizationExists(command.organizationId)) return notFound("No such Organization");
      if (rights.grants.some((g) => g.id === command.grantId)) return conflict("A Grant with this identity already exists");
      if (command.memberId === SYSTEM) return invalid("kantban itself cannot be given Grants");
      if (!ROLE_ORDER.includes(command.role)) return invalid(`There is no role called ${String(command.role)}`);
      return undefined;
    case "revoke":
      return undefined;
    case "createLocalAccount": {
      const asGrant = integrityViolation(rights, { ...command, kind: "grant" });
      if (asGrant !== undefined) return asGrant;
      if (!isValidUsername(command.username)) {
        return invalid("A username may contain only letters, digits, dots, underscores and hyphens");
      }
      const taken = command.username.toLowerCase();
      if (rights.accounts.some((a) => a.username.toLowerCase() === taken)) return conflict("That username is already taken");
      if (rights.accounts.some((a) => a.memberId === command.memberId)) return conflict("That Member already has a Local Account");
      return undefined;
    }
    case "resetLocalAccount":
      if (!rights.accounts.some((a) => a.memberId === command.memberId)) return notFound("That Member has no Local Account");
      return undefined;
    case "renameOrganization":
      if (!organizationExists(command.organizationId)) return notFound("No such Organization");
      if (command.name.trim() === "") return invalid("An Organization needs a name");
      return undefined;
    case "createOrganization":
      if (command.name.trim() === "") return invalid("An Organization needs a name");
      if (organizationExists(command.organizationId)) return conflict("An Organization with this identity already exists");
      if (!organizationExists(command.parentId)) return notFound("No such parent Organization");
      return undefined;
    case "moveOrganization":
      if (!organizationExists(command.organizationId)) return notFound("No such Organization");
      if (!organizationExists(command.newParentId)) return notFound("No such parent Organization");
      return undefined;
  }
}

export function executeRights(rights: Rights, actor: MemberId, command: RightsCommand): RightsOutcome {
  const violation = integrityViolation(rights, command);
  if (violation !== undefined) return violation;
  // Creating a Local Account takes exactly the authority of making its first Grant.
  const request: Request =
    command.kind === "createLocalAccount"
      ? { ...command, kind: "grant" }
      : command.kind === "renameOrganization"
        ? { kind: "administer", organizationId: command.organizationId }
        : command;
  const decision = permits(rights, actor, request);
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  switch (command.kind) {
    case "createLocalAccount": {
      const { grantId, memberId, username, organizationId, role, delegable } = command;
      return {
        ok: true,
        rights: {
          ...rights,
          accounts: [...rights.accounts, { memberId, username, disabled: false }],
          grants: [...rights.grants, { id: grantId, memberId, organizationId, role, delegable }],
        },
      };
    }
    case "resetLocalAccount":
      // The new password is the server's concern; the domain decides only whether the reset is allowed.
      return { ok: true, rights };
    case "renameOrganization":
      return {
        ok: true,
        rights: {
          ...rights,
          organizations: rights.organizations.map((o) => (o.id === command.organizationId ? { ...o, name: command.name.trim() } : o)),
        },
      };
    case "grant": {
      const { grantId, memberId, organizationId, role, delegable } = command;
      return {
        ok: true,
        rights: { ...rights, grants: [...rights.grants, { id: grantId, memberId, organizationId, role, delegable }] },
      };
    }
    case "revoke":
      // Only this Grant goes: Grants its holder made belong to their Organizations, not to the holder.
      return { ok: true, rights: { ...rights, grants: rights.grants.filter((g) => g.id !== command.grantId) } };
    case "createOrganization":
      return {
        ok: true,
        rights: {
          ...rights,
          organizations: [...rights.organizations, { id: command.organizationId, parentId: command.parentId, name: command.name.trim() }],
        },
      };
    case "moveOrganization":
      return {
        ok: true,
        rights: {
          ...rights,
          organizations: rights.organizations.map((o) =>
            o.id === command.organizationId ? { ...o, parentId: command.newParentId } : o,
          ),
        },
      };
  }
}

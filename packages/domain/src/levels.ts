import type { Flow, LevelId, Stamp } from "./flow.ts";
import { conflict, invalid, notFound, type Refusal } from "./refusal.ts";
import { isWithin, permits, type OrganizationId, type Rights } from "./rights.ts";

type Level = { id: LevelId; name: string };

export type LevelCommand =
  | { kind: "defineLevelScheme"; levelSchemeId: string; organizationId: OrganizationId; levels: Level[] }
  | { kind: "renameLevel"; levelId: LevelId; name: string }
  /** Levels can only be added at the top or the bottom: anything else would re-level Work Items already in use. */
  | { kind: "addLevel"; levelSchemeId: string; level: Level; position: "top" | "bottom" };

export type LevelHistoryEntry = Stamp &
  (
    | { kind: "levelSchemeDefined"; levelSchemeId: string; organizationId: OrganizationId; levels: Level[] }
    | { kind: "levelRenamed"; levelSchemeId: string; levelId: LevelId; from: string; to: string }
    | { kind: "levelAdded"; levelSchemeId: string; level: Level; position: "top" | "bottom" }
  );

export type LevelOutcome = { ok: true; flow: Flow; history: LevelHistoryEntry[] } | Refusal;

type Scheme = Flow["levelSchemes"][number];

export function executeLevel(rights: Rights, flow: Flow, stamp: Stamp, command: LevelCommand): LevelOutcome {
  const levelInUse = (id: LevelId) => flow.levelSchemes.some((s) => s.levels.some((l) => l.id === id));
  const unnamed = (levels: Level[]) => levels.some((l) => l.name.trim() === "");
  const administer = (organizationId: OrganizationId): Refusal | undefined => {
    const decision = permits(rights, stamp.actor, { kind: "administer", organizationId });
    return decision.allowed ? undefined : { ok: false, reason: decision.reason, refusal: decision.refusal };
  };
  const replace = (scheme: Scheme): Flow => ({ ...flow, levelSchemes: flow.levelSchemes.map((s) => (s.id === scheme.id ? scheme : s)) });

  switch (command.kind) {
    case "defineLevelScheme": {
      const { levelSchemeId, organizationId, levels } = command;
      if (!rights.organizations.some((o) => o.id === organizationId)) return notFound("No such Organization");
      const refused = administer(organizationId);
      if (refused !== undefined) return refused;
      if (flow.levelSchemes.some((s) => s.id === levelSchemeId)) return conflict("A Level Scheme with this identity already exists");
      if (levels.length === 0) return invalid("A Level Scheme needs at least one Level");
      if (unnamed(levels)) return invalid("Every Level needs a name");
      if (levels.some(({ id }) => levelInUse(id)) || new Set(levels.map((l) => l.id)).size !== levels.length) {
        return conflict("A Level with this identity already exists");
      }
      // Descendants inherit their ancestors' Levels unchanged, so no Organization above or below may have its own.
      const clash = flow.levelSchemes.find(
        (s) => isWithin(rights, organizationId, s.organizationId) || isWithin(rights, s.organizationId, organizationId),
      );
      if (clash !== undefined) return invalid("An Organization above or below this one already defines a Level Scheme");
      const named = levels.map((l) => ({ id: l.id, name: l.name.trim() }));
      return {
        ok: true,
        flow: { ...flow, levelSchemes: [...flow.levelSchemes, { id: levelSchemeId, organizationId, levels: named }] },
        history: [{ ...stamp, kind: "levelSchemeDefined", levelSchemeId, organizationId, levels: named }],
      };
    }
    case "renameLevel": {
      const scheme = flow.levelSchemes.find((s) => s.levels.some((l) => l.id === command.levelId));
      if (scheme === undefined) return notFound("No such Level");
      const refused = administer(scheme.organizationId);
      if (refused !== undefined) return refused;
      const name = command.name.trim();
      if (name === "") return invalid("Every Level needs a name");
      const level = scheme.levels.find((l) => l.id === command.levelId)!;
      return {
        ok: true,
        flow: replace({ ...scheme, levels: scheme.levels.map((l) => (l.id === level.id ? { ...l, name } : l)) }),
        history: [{ ...stamp, kind: "levelRenamed", levelSchemeId: scheme.id, levelId: level.id, from: level.name, to: name }],
      };
    }
    case "addLevel": {
      const scheme = flow.levelSchemes.find((s) => s.id === command.levelSchemeId);
      if (scheme === undefined) return notFound("No such Level Scheme");
      const refused = administer(scheme.organizationId);
      if (refused !== undefined) return refused;
      if (unnamed([command.level])) return invalid("Every Level needs a name");
      if (levelInUse(command.level.id)) return conflict("A Level with this identity already exists");
      const level = { id: command.level.id, name: command.level.name.trim() };
      const levels = command.position === "top" ? [level, ...scheme.levels] : [...scheme.levels, level];
      return {
        ok: true,
        flow: replace({ ...scheme, levels }),
        history: [{ ...stamp, kind: "levelAdded", levelSchemeId: scheme.id, level, position: command.position }],
      };
    }
  }
}

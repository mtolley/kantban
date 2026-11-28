import { conflict, forbidden, invalid, notFound, type Refusal } from "./refusal.ts";
import { stateOf, type DependencyId, type Flow, type Stamp, type WorkItemId } from "./flow.ts";
import { permits } from "./rights.ts";
import type { Snapshot } from "./snapshot.ts";
import { visibilityOf } from "./visibility.ts";

export type DependencyCommand =
  | { kind: "addDependency"; dependencyId: DependencyId; dependentId: WorkItemId; dependsOnId: WorkItemId }
  | { kind: "removeDependency"; dependencyId: DependencyId };

export type DependencyHistoryEntry = Stamp & {
  kind: "dependencyAdded" | "dependencyRemoved";
  dependencyId: DependencyId;
  dependentId: WorkItemId;
  dependsOnId: WorkItemId;
};

export type DependencyOutcome = { ok: true; flow: Flow; history: DependencyHistoryEntry[] } | Refusal;

export function executeDependency(snapshot: Snapshot, stamp: Stamp, command: DependencyCommand): DependencyOutcome {
  const { flow } = snapshot;
  const dependency =
    command.kind === "addDependency"
      ? { id: command.dependencyId, dependentId: command.dependentId, dependsOnId: command.dependsOnId }
      : flow.dependencies.find((d) => d.id === command.dependencyId);
  if (dependency === undefined) return notFound("No such Dependency");

  // Both creating and removing take Contributor on the dependent side and sight of the other side.
  const dependent = flow.workItems.find((w) => w.id === dependency.dependentId);
  const dependsOn = flow.workItems.find((w) => w.id === dependency.dependsOnId);
  const board = flow.boards.find((b) => b.id === dependent?.boardId);
  if (dependent === undefined || dependsOn === undefined || board === undefined) return notFound("No such Work Item");
  const decision = permits(snapshot.rights, stamp.actor, { kind: "contribute", organizationId: board.organizationId });
  if (!decision.allowed) return { ok: false, reason: decision.reason, refusal: decision.refusal };
  if (visibilityOf(snapshot, stamp.actor, dependsOn.id) === "none") {
    return forbidden("You can only depend on a Work Item you can see");
  }

  if (command.kind === "removeDependency") {
    return {
      ok: true,
      flow: { ...flow, dependencies: flow.dependencies.filter((d) => d.id !== dependency.id) },
      history: [{ ...stamp, kind: "dependencyRemoved", dependencyId: dependency.id, dependentId: dependent.id, dependsOnId: dependsOn.id }],
    };
  }

  if (flow.dependencies.some((d) => d.id === dependency.id)) return conflict("A Dependency with this identity already exists");
  if (dependent.archived || dependsOn.archived) return invalid("Archived Work Items cannot take part in Dependencies");
  if (dependent.id === dependsOn.id) return invalid("A Work Item cannot depend on itself");
  if (flow.dependencies.some((d) => d.dependentId === dependent.id && d.dependsOnId === dependsOn.id)) {
    return conflict("This Dependency already exists");
  }
  if (reaches(flow, dependsOn.id, dependent.id)) return invalid("That Dependency would create a cycle");

  return {
    ok: true,
    flow: { ...flow, dependencies: [...flow.dependencies, dependency] },
    history: [{ ...stamp, kind: "dependencyAdded", dependencyId: dependency.id, dependentId: dependent.id, dependsOnId: dependsOn.id }],
  };
}

/** True when `from` already depends, directly or through others, on `to`. */
function reaches(flow: Flow, from: WorkItemId, to: WorkItemId): boolean {
  const seen = new Set<WorkItemId>();
  const pending = [from];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current === to) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const d of flow.dependencies) if (d.dependentId === current) pending.push(d.dependsOnId);
  }
  return false;
}

export type DependencyEnd = { id: DependencyId; workItemId: WorkItemId; open: boolean };

/**
 * The Dependencies touching a Work Item, each naming the Work Item at its other end: those it is waiting on
 * and those that need it. A Dependency is open while the Work Item depended on is not Done. Archived Work
 * Items take no part.
 */
export function dependenciesOf(flow: Flow, workItemId: WorkItemId): { waitingOn: DependencyEnd[]; neededBy: DependencyEnd[] } {
  const archived = (id: WorkItemId) => flow.workItems.find((w) => w.id === id)?.archived !== false;
  const live = flow.dependencies.filter((d) => !archived(d.dependentId) && !archived(d.dependsOnId));
  const open = (d: Flow["dependencies"][number]) => stateOf(flow, d.dependsOnId) !== "Done";
  return {
    waitingOn: live.filter((d) => d.dependentId === workItemId).map((d) => ({ id: d.id, workItemId: d.dependsOnId, open: open(d) })),
    neededBy: live.filter((d) => d.dependsOnId === workItemId).map((d) => ({ id: d.id, workItemId: d.dependentId, open: open(d) })),
  };
}

import { boardOfColumn, descendantsOf, type BoardId, type Flow, type WorkItemId } from "./flow.ts";
import { isWithin } from "./rights.ts";
import type { Command, Snapshot } from "./snapshot.ts";

/**
 * The part of a Snapshot that a command can read (ADR 0007): all of the Rights, and only the Flow it may affect.
 * `execute` decides the same on the neighbourhood as on the whole Snapshot; the server's loaders must fetch exactly this.
 */
export function neighbourhood(snapshot: Snapshot, command: Command): Snapshot {
  const scope = new Scope(snapshot);
  for (const step of planFor(command)) scope.apply(step);
  return { rights: snapshot.rights, flow: scope.toFlow() };
}

/**
 * One step of loading a neighbourhood. The domain interprets steps in memory; the server interprets
 * the same steps against Postgres, so each step has exactly one meaning in both places.
 */
export type LoadStep =
  /** A Work Item, if it exists, with its Board's configuration. */
  | { op: "item"; workItemId: WorkItemId }
  /** A Work Item's Board, with every Work Item on it (archived included). */
  | { op: "wholeBoardOfItem"; workItemId: WorkItemId }
  /** The Work Item, each ancestor, each of their children, and each of their Boards whole. */
  | { op: "chainFrom"; workItemId: WorkItemId }
  /** As chainFrom, starting at the Work Item's parent; the Work Item itself is loaded too. */
  | { op: "chainAbove"; workItemId: WorkItemId }
  | { op: "children"; workItemId: WorkItemId }
  /** A Board's configuration, if it exists. */
  | { op: "board"; boardId: BoardId }
  | { op: "wholeBoard"; boardId: BoardId }
  | { op: "boardOfColumn"; columnId: string }
  | { op: "wholeBoardOfColumn"; columnId: string }
  | { op: "dependency"; dependencyId: string }
  /** What creating or removing a Dependency between these two Work Items reads. */
  | { op: "dependencyEnds"; dependentId: WorkItemId; dependsOnId: WorkItemId }
  /** As dependencyEnds, for an existing Dependency's two Work Items. */
  | { op: "dependencyEndsOf"; dependencyId: string }
  /** Every Board in an Organization's subtree whole, with each of their Work Items' parent and children. */
  | { op: "subtreeWithLinks"; organizationId: string }
  /** Every Work Item a Member owns. */
  | { op: "ownedBy"; memberId: string };

/** The steps that load what `command` can read. */
export function planFor(command: Command): LoadStep[] {
  switch (command.kind) {
    case "grant":
    case "revoke":
    case "createOrganization":
    case "createLocalAccount":
    case "resetLocalAccount":
    case "renameOrganization":
    // Level Schemes are always loaded whole.
    case "defineLevelScheme":
    case "renameLevel":
    case "addLevel":
      return [];
    case "moveOrganization":
      return [{ op: "subtreeWithLinks", organizationId: command.organizationId }];
    case "offboardMember":
    case "disableLocalAccount":
      return [{ op: "ownedBy", memberId: command.memberId }];

    case "createBoard":
      return [{ op: "board", boardId: command.boardId }, ...command.columns.map((c): LoadStep => ({ op: "boardOfColumn", columnId: c.id }))];
    case "addColumn":
      return [
        { op: "wholeBoard", boardId: command.boardId },
        { op: "boardOfColumn", columnId: command.column.id },
      ];
    case "reorderColumns":
    case "setWipLimit":
      return [{ op: "wholeBoard", boardId: command.boardId }];
    case "renameColumn":
    case "remapColumn":
    case "removeColumn":
      return [{ op: "wholeBoardOfColumn", columnId: command.columnId }];

    case "addWorkItem":
      return [
        { op: "item", workItemId: command.workItemId },
        { op: "wholeBoardOfColumn", columnId: command.columnId },
        ...(command.parentId === null ? [] : [{ op: "chainFrom", workItemId: command.parentId } as const]),
      ];
    case "moveWorkItem":
      return [
        { op: "wholeBoardOfItem", workItemId: command.workItemId },
        { op: "wholeBoardOfColumn", columnId: command.columnId },
        { op: "chainAbove", workItemId: command.workItemId },
        // Its own children decide whether it is a parent, whose State cannot be set by hand.
        { op: "children", workItemId: command.workItemId },
        ...(command.beforeWorkItemId === undefined ? [] : [{ op: "item", workItemId: command.beforeWorkItemId } as const]),
      ];
    case "reorderWorkItem":
      return [
        { op: "wholeBoardOfItem", workItemId: command.workItemId },
        ...(command.beforeWorkItemId === null ? [] : [{ op: "item", workItemId: command.beforeWorkItemId } as const]),
      ];
    case "reparentWorkItem":
      return [
        { op: "wholeBoardOfItem", workItemId: command.workItemId },
        { op: "chainAbove", workItemId: command.workItemId },
        ...(command.parentId === null ? [] : [{ op: "chainFrom", workItemId: command.parentId } as const]),
      ];
    case "archiveWorkItem":
      return [
        { op: "wholeBoardOfItem", workItemId: command.workItemId },
        { op: "chainAbove", workItemId: command.workItemId },
        { op: "children", workItemId: command.workItemId },
      ];
    case "moveWorkItemToBoard":
      return [
        { op: "wholeBoardOfItem", workItemId: command.workItemId },
        { op: "wholeBoard", boardId: command.boardId },
        { op: "chainAbove", workItemId: command.workItemId },
      ];
    case "editWorkItem":
    case "addOwner":
    case "removeOwner":
      return [{ op: "item", workItemId: command.workItemId }];

    case "addDependency":
      return [
        { op: "dependency", dependencyId: command.dependencyId },
        { op: "dependencyEnds", dependentId: command.dependentId, dependsOnId: command.dependsOnId },
      ];
    case "removeDependency":
      return [
        { op: "dependency", dependencyId: command.dependencyId },
        { op: "dependencyEndsOf", dependencyId: command.dependencyId },
      ];
  }
}

/** Collects the identities a command needs, then cuts them out of the whole Flow. */
class Scope {
  private readonly workItems = new Set<WorkItemId>();
  private readonly boards = new Set<BoardId>();
  private readonly dependencies = new Set<string>();
  private readonly snapshot: Snapshot;
  private readonly flow: Flow;

  constructor(snapshot: Snapshot) {
    this.snapshot = snapshot;
    this.flow = snapshot.flow;
  }

  apply(step: LoadStep): void {
    switch (step.op) {
      case "item":
        return this.item(step.workItemId);
      case "wholeBoardOfItem":
        return this.wholeBoardOfItem(step.workItemId);
      case "chainFrom":
        return this.chainFrom(step.workItemId);
      case "chainAbove":
        return this.chainAbove(step.workItemId);
      case "children":
        return this.children(step.workItemId);
      case "board":
        return this.board(step.boardId);
      case "wholeBoard":
        return this.wholeBoard(step.boardId);
      case "boardOfColumn":
        return this.boardOfColumn(step.columnId);
      case "wholeBoardOfColumn":
        return this.wholeBoardOfColumn(step.columnId);
      case "dependency":
        return this.dependency(step.dependencyId);
      case "dependencyEnds":
        return this.dependencyEnds(step.dependentId, step.dependsOnId);
      case "dependencyEndsOf": {
        const d = this.flow.dependencies.find((x) => x.id === step.dependencyId);
        if (d !== undefined) this.dependencyEnds(d.dependentId, d.dependsOnId);
        return;
      }
      case "subtreeWithLinks": {
        const inSubtree = this.flow.boards.filter((b) => isWithin(this.snapshot.rights, b.organizationId, step.organizationId));
        for (const b of inSubtree) this.wholeBoard(b.id);
        for (const w of this.flow.workItems) if (inSubtree.some((b) => b.id === w.boardId)) this.linksOf(w.id);
        return;
      }
      case "ownedBy":
        for (const w of this.flow.workItems) if (w.owners.includes(step.memberId)) this.item(w.id);
        return;
    }
  }

  /** A Work Item (if it exists) with its Board's configuration. */
  item(id: WorkItemId): void {
    const w = this.flow.workItems.find((x) => x.id === id);
    if (w === undefined || this.workItems.has(id)) return;
    this.workItems.add(id);
    this.boards.add(w.boardId);
  }

  board(id: BoardId): void {
    if (this.flow.boards.some((b) => b.id === id)) this.boards.add(id);
  }

  boardOfColumn(columnId: string): void {
    const b = boardOfColumn(this.flow, columnId);
    if (b !== undefined) this.boards.add(b.id);
  }

  /** A Board with every Work Item on it, archived included: needed for WIP counts and rank order. */
  wholeBoard(id: BoardId): void {
    this.board(id);
    for (const w of this.flow.workItems) if (w.boardId === id) this.item(w.id);
  }

  wholeBoardOfColumn(columnId: string): void {
    const b = boardOfColumn(this.flow, columnId);
    if (b !== undefined) this.wholeBoard(b.id);
  }

  wholeBoardOfItem(id: WorkItemId): void {
    this.item(id);
    const w = this.flow.workItems.find((x) => x.id === id);
    if (w !== undefined) this.wholeBoard(w.boardId);
  }

  children(id: WorkItemId): void {
    for (const w of this.flow.workItems) if (w.parentId === id) this.item(w.id);
  }

  /**
   * Everything a change of derived State starting at `id` can read or move: `id` and each ancestor,
   * each of their children (whose States decide theirs), and each of their Boards whole (whose WIP they change).
   */
  chainFrom(id: WorkItemId): void {
    let current: WorkItemId | null = id;
    while (current !== null) {
      this.wholeBoardOfItem(current);
      this.children(current);
      current = this.flow.workItems.find((w) => w.id === current)?.parentId ?? null;
    }
  }

  chainAbove(id: WorkItemId): void {
    this.item(id);
    const parentId = this.flow.workItems.find((w) => w.id === id)?.parentId;
    if (parentId !== undefined && parentId !== null) this.chainFrom(parentId);
  }

  /** A Work Item's parent and children, wherever they are. */
  linksOf(id: WorkItemId): void {
    const parentId = this.flow.workItems.find((w) => w.id === id)?.parentId;
    if (parentId !== undefined && parentId !== null) this.item(parentId);
    this.children(id);
  }

  dependency(id: string): void {
    if (this.flow.dependencies.some((d) => d.id === id)) this.dependencies.add(id);
  }

  /**
   * What creating or removing a Dependency reads: both Work Items, everything that decides whether the
   * actor can see the one depended on (its ancestors and descendants), the dependent's existing
   * Dependencies (duplicates), and every Dependency reachable from the one depended on (cycles).
   */
  dependencyEnds(dependentId: WorkItemId, dependsOnId: WorkItemId): void {
    this.item(dependentId);
    this.item(dependsOnId);
    let ancestor = this.flow.workItems.find((w) => w.id === dependsOnId)?.parentId ?? null;
    while (ancestor !== null) {
      this.item(ancestor);
      ancestor = this.flow.workItems.find((w) => w.id === ancestor)?.parentId ?? null;
    }
    for (const id of descendantsOf(this.flow, dependsOnId)) this.item(id);
    for (const d of this.flow.dependencies) if (d.dependentId === dependentId) this.dependencies.add(d.id);
    const pending = [dependsOnId];
    const seen = new Set<WorkItemId>();
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const d of this.flow.dependencies) {
        if (d.dependentId !== current) continue;
        this.dependencies.add(d.id);
        pending.push(d.dependsOnId);
      }
    }
  }

  toFlow(): Flow {
    return {
      levelSchemes: this.flow.levelSchemes,
      boards: this.flow.boards.filter((b) => this.boards.has(b.id)),
      workItems: this.flow.workItems.filter((w) => this.workItems.has(w.id)),
      dependencies: this.flow.dependencies.filter((d) => this.dependencies.has(d.id)),
    };
  }
}

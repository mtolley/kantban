import { boardOfColumn, descendantsOf, type BoardId, type Flow, type WorkItemId } from "./flow.ts";
import { isWithin } from "./rights.ts";
import type { Command, Snapshot } from "./snapshot.ts";

/**
 * The part of a Snapshot that a command can read (ADR 0007): all of the Rights, and only the Flow it may affect.
 * `execute` decides the same on the neighbourhood as on the whole Snapshot; the server's loaders must fetch exactly this.
 */
export function neighbourhood(snapshot: Snapshot, command: Command): Snapshot {
  const scope = new Scope(snapshot.flow);

  switch (command.kind) {
    case "grant":
    case "revoke":
    case "createOrganization":
      break;
    case "moveOrganization": {
      // Every Board in the moved subtree, with its Work Items and their links out of it.
      for (const board of snapshot.flow.boards) {
        if (isWithin(snapshot.rights, board.organizationId, command.organizationId)) scope.wholeBoard(board.id);
      }
      for (const id of [...scope.workItems]) scope.linksOf(id);
      break;
    }
    case "offboardMember":
      for (const w of snapshot.flow.workItems) if (w.owners.includes(command.memberId)) scope.item(w.id);
      break;

    case "createBoard":
      scope.board(command.boardId);
      for (const c of command.columns) scope.boardOfColumn(c.id);
      break;
    case "addColumn":
      scope.wholeBoard(command.boardId);
      scope.boardOfColumn(command.column.id);
      break;
    case "reorderColumns":
    case "setWipLimit":
      scope.wholeBoard(command.boardId);
      break;
    case "renameColumn":
    case "remapColumn":
    case "removeColumn":
      scope.wholeBoardOfColumn(command.columnId);
      break;

    case "addWorkItem":
      scope.item(command.workItemId);
      scope.wholeBoardOfColumn(command.columnId);
      if (command.parentId !== null) scope.chainFrom(command.parentId);
      break;
    case "moveWorkItem":
      scope.wholeBoardOfItem(command.workItemId);
      scope.wholeBoardOfColumn(command.columnId);
      scope.chainAbove(command.workItemId);
      // Its own children decide whether it is a parent, whose State cannot be set by hand.
      scope.children(command.workItemId);
      scope.itemIfExists(command.beforeWorkItemId);
      break;
    case "reorderWorkItem":
      scope.wholeBoardOfItem(command.workItemId);
      scope.itemIfExists(command.beforeWorkItemId ?? undefined);
      break;
    case "reparentWorkItem":
      scope.wholeBoardOfItem(command.workItemId);
      scope.chainAbove(command.workItemId);
      if (command.parentId !== null) scope.chainFrom(command.parentId);
      break;
    case "archiveWorkItem":
      scope.wholeBoardOfItem(command.workItemId);
      scope.chainAbove(command.workItemId);
      scope.children(command.workItemId);
      break;
    case "moveWorkItemToBoard":
      scope.wholeBoardOfItem(command.workItemId);
      scope.wholeBoard(command.boardId);
      scope.chainAbove(command.workItemId);
      break;
    case "editWorkItem":
    case "addOwner":
    case "removeOwner":
      scope.item(command.workItemId);
      break;

    case "addDependency":
      scope.dependency(command.dependencyId);
      scope.dependencyEnds(command.dependentId, command.dependsOnId);
      break;
    case "removeDependency": {
      const dependency = snapshot.flow.dependencies.find((d) => d.id === command.dependencyId);
      scope.dependency(command.dependencyId);
      if (dependency !== undefined) scope.dependencyEnds(dependency.dependentId, dependency.dependsOnId);
      break;
    }
  }

  return { rights: snapshot.rights, flow: scope.toFlow() };
}

/** Collects the identities a command needs, then cuts them out of the whole Flow. */
class Scope {
  readonly workItems = new Set<WorkItemId>();
  private readonly boards = new Set<BoardId>();
  private readonly dependencies = new Set<string>();

  constructor(private readonly flow: Flow) {}

  /** A Work Item (if it exists) with its Board's configuration. */
  item(id: WorkItemId): void {
    const w = this.flow.workItems.find((x) => x.id === id);
    if (w === undefined || this.workItems.has(id)) return;
    this.workItems.add(id);
    this.boards.add(w.boardId);
  }

  itemIfExists(id: WorkItemId | undefined): void {
    if (id !== undefined) this.item(id);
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

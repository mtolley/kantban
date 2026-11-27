import { planFor, type Command, type LoadStep, type Snapshot } from "@kantban/domain";
import { sql } from "kysely";
import { readFlow, readRights, type Queryable } from "../db/store.ts";

/**
 * Loads from Postgres exactly what the domain's `neighbourhood(snapshot, command)` would cut out of the
 * whole Snapshot (ADR 0007), by interpreting the same load plan step for step.
 */
export async function loadNeighbourhood(db: Queryable, command: Command): Promise<Snapshot> {
  const scope = new DbScope(db);
  for (const step of planFor(command)) await scope.apply(step);
  const [rights, flow] = await Promise.all([readRights(db), readFlow(db, scope.ids())]);
  return { rights, flow };
}

type Row = { id: string; board_id: string; parent_id: string | null };

/** The SQL twin of the domain's in-memory Scope: each step must collect the same identities. */
class DbScope {
  private readonly workItems = new Set<string>();
  private readonly boards = new Set<string>();
  private readonly dependencies = new Set<string>();

  private readonly db: Queryable;

  constructor(db: Queryable) {
    this.db = db;
  }

  ids() {
    return { boards: [...this.boards], workItems: [...this.workItems], dependencies: [...this.dependencies] };
  }

  async apply(step: LoadStep): Promise<void> {
    switch (step.op) {
      case "item":
        await this.item(step.workItemId);
        return;
      case "wholeBoardOfItem":
        return this.wholeBoardOfItem(step.workItemId);
      case "chainFrom":
        return this.chainFrom(step.workItemId);
      case "chainAbove": {
        const row = await this.item(step.workItemId);
        if (row?.parent_id != null) await this.chainFrom(row.parent_id);
        return;
      }
      case "children":
        return this.children(step.workItemId);
      case "board":
        return this.board(step.boardId);
      case "wholeBoard":
        return this.wholeBoard(step.boardId);
      case "boardOfColumn": {
        const boardId = await this.boardIdOfColumn(step.columnId);
        if (boardId !== undefined) this.boards.add(boardId);
        return;
      }
      case "wholeBoardOfColumn": {
        const boardId = await this.boardIdOfColumn(step.columnId);
        if (boardId !== undefined) await this.wholeBoard(boardId);
        return;
      }
      case "dependency":
        return this.dependency(step.dependencyId);
      case "dependencyEnds":
        return this.dependencyEnds(step.dependentId, step.dependsOnId);
      case "dependencyEndsOf": {
        const d = await this.db.selectFrom("dependencies").selectAll().where("id", "=", step.dependencyId).executeTakeFirst();
        if (d !== undefined) await this.dependencyEnds(d.dependent_id, d.depends_on_id);
        return;
      }
      case "subtreeWithLinks": {
        const boards = await this.db
          .selectFrom("boards")
          .innerJoin("organizations as o", "o.id", "boards.organization_id")
          .select("boards.id")
          .where(sql<boolean>`o.path <@ (SELECT path FROM organizations WHERE id = ${step.organizationId})`)
          .execute();
        for (const b of boards) await this.wholeBoard(b.id);
        const items = await this.rowsWhere("board_id", boards.map((b) => b.id));
        for (const w of items) {
          if (w.parent_id !== null) await this.item(w.parent_id);
          await this.children(w.id);
        }
        return;
      }
      case "ownedBy": {
        const owned = await this.db
          .selectFrom("work_items")
          .select(["id", "board_id", "parent_id"])
          .where(sql<boolean>`owners @> ARRAY[${step.memberId}]::text[]`)
          .execute();
        for (const w of owned) this.add(w);
        return;
      }
    }
  }

  private add(row: Row): void {
    this.workItems.add(row.id);
    this.boards.add(row.board_id);
  }

  private async rowsWhere(column: "id" | "board_id" | "parent_id", values: string[]): Promise<Row[]> {
    if (values.length === 0) return [];
    return this.db.selectFrom("work_items").select(["id", "board_id", "parent_id"]).where(column, "in", values).execute();
  }

  private async item(id: string): Promise<Row | undefined> {
    const [row] = await this.rowsWhere("id", [id]);
    if (row !== undefined) this.add(row);
    return row;
  }

  private async board(id: string): Promise<void> {
    const found = await this.db.selectFrom("boards").select("id").where("id", "=", id).executeTakeFirst();
    if (found !== undefined) this.boards.add(id);
  }

  private async boardIdOfColumn(columnId: string): Promise<string | undefined> {
    return (await this.db.selectFrom("columns").select("board_id").where("id", "=", columnId).executeTakeFirst())?.board_id;
  }

  private async wholeBoard(id: string): Promise<void> {
    await this.board(id);
    for (const row of await this.rowsWhere("board_id", [id])) this.add(row);
  }

  private async wholeBoardOfItem(id: string): Promise<void> {
    const row = await this.item(id);
    if (row !== undefined) await this.wholeBoard(row.board_id);
  }

  private async children(id: string): Promise<void> {
    for (const row of await this.rowsWhere("parent_id", [id])) this.add(row);
  }

  private async chainFrom(id: string): Promise<void> {
    let current: string | null = id;
    while (current !== null) {
      const row = await this.item(current);
      if (row === undefined) return;
      await this.wholeBoard(row.board_id);
      await this.children(current);
      current = row.parent_id;
    }
  }

  private async dependency(id: string): Promise<void> {
    const found = await this.db.selectFrom("dependencies").select("id").where("id", "=", id).executeTakeFirst();
    if (found !== undefined) this.dependencies.add(id);
  }

  /** See the domain's Scope.dependencyEnds: both ends, the depended-on item's ancestors and descendants, and the Dependencies that decide duplicates and cycles. */
  private async dependencyEnds(dependentId: string, dependsOnId: string): Promise<void> {
    await this.item(dependentId);
    let current = (await this.item(dependsOnId))?.parent_id ?? null;
    while (current !== null) current = (await this.item(current))?.parent_id ?? null;

    const descendants = await sql<Row>`
      WITH RECURSIVE below AS (
        SELECT id, board_id, parent_id FROM work_items WHERE parent_id = ${dependsOnId}
        UNION SELECT w.id, w.board_id, w.parent_id FROM work_items w JOIN below b ON w.parent_id = b.id
      ) SELECT * FROM below`.execute(this.db);
    for (const row of descendants.rows) this.add(row);

    const ofDependent = await this.db.selectFrom("dependencies").select("id").where("dependent_id", "=", dependentId).execute();
    for (const d of ofDependent) this.dependencies.add(d.id);

    const reachable = await sql<{ id: string }>`
      WITH RECURSIVE chain AS (
        SELECT id, depends_on_id FROM dependencies WHERE dependent_id = ${dependsOnId}
        UNION SELECT d.id, d.depends_on_id FROM dependencies d JOIN chain c ON d.dependent_id = c.depends_on_id
      ) SELECT id FROM chain`.execute(this.db);
    for (const d of reachable.rows) this.dependencies.add(d.id);
  }
}

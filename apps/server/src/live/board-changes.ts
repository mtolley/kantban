import type { HistoryEntry, Snapshot } from "@kantban/domain";
import { sql } from "kysely";
import pg from "pg";
import type { Queryable } from "../db/store.ts";

const CHANNEL = "kantban_board_changes";
/** Postgres refuses a NOTIFY payload of 8000 bytes or more; identities are split across payloads below that. */
const PAYLOAD_LIMIT = 7000;

/** Hears which Boards each committed command changed, on every replica. */
export type BoardChanges = {
  /**
   * Calls `listener` whenever the Board changes, with the History position the change reflects, or null when
   * changes may have been missed. Returns how to stop.
   */
  subscribe(boardId: string, listener: (position: number | null) => void): () => void;
  close(): Promise<void>;
};

type Announcement = { position: number; boards: string[] };

/**
 * The Boards whose view a command changed (ADR 0009): Boards and Columns that changed, the Boards of Work Items
 * that changed (both Boards of a hand-over), Boards named in its History (Breaches), and the Boards holding
 * children of a Work Item whose title or Column changed, since their cards show its summary.
 */
export async function boardsTouched(db: Queryable, before: Snapshot, after: Snapshot, history: HistoryEntry[]): Promise<string[]> {
  const touched = new Set<string>();
  const differing = <T extends { id: string }>(old: T[], next: T[]): [T | undefined, T | undefined][] => {
    const oldById = new Map(old.map((x) => [x.id, x]));
    const nextIds = new Set(next.map((x) => x.id));
    return [
      ...next.map((x): [T | undefined, T | undefined] => [oldById.get(x.id), x]).filter(([was, is]) => JSON.stringify(was) !== JSON.stringify(is)),
      ...old.filter((x) => !nextIds.has(x.id)).map((x): [T, undefined] => [x, undefined]),
    ];
  };
  for (const [was, is] of differing(before.flow.boards, after.flow.boards)) touched.add((is ?? was)!.id);
  const summariesChanged: string[] = [];
  for (const [was, is] of differing(before.flow.workItems, after.flow.workItems)) {
    for (const item of [was, is]) if (item !== undefined) touched.add(item.boardId);
    if (was !== undefined && (is === undefined || was.title !== is.title || was.columnId !== is.columnId)) summariesChanged.push(was.id);
  }
  for (const entry of history) {
    const boardId = (entry as { boardId?: unknown }).boardId;
    if (typeof boardId === "string") touched.add(boardId);
  }
  if (summariesChanged.length > 0) {
    const children = await db.selectFrom("work_items").select("board_id").distinct().where("parent_id", "in", summariesChanged).execute();
    for (const child of children) touched.add(child.board_id);
  }
  return [...touched];
}

/**
 * Announces changed Boards from inside the transaction that changed them. Postgres delivers the announcement
 * only if and when that transaction commits.
 */
export async function announceBoardChanges(tx: Queryable, boards: string[], position: number): Promise<void> {
  const payloads: Announcement[] = [];
  for (const board of boards) {
    const last = payloads.at(-1);
    if (last !== undefined && Buffer.byteLength(JSON.stringify({ ...last, boards: [...last.boards, board] })) < PAYLOAD_LIMIT) last.boards.push(board);
    else payloads.push({ position, boards: [board] });
  }
  for (const payload of payloads) await sql`SELECT pg_notify(${CHANNEL}, ${JSON.stringify(payload)})`.execute(tx);
}

/**
 * Listens for announcements on one dedicated connection. If the connection drops, it reconnects and tells every
 * subscriber that changes may have been missed.
 */
export async function listenForBoardChanges(connectionString: string): Promise<BoardChanges> {
  const subscribers = new Map<string, Set<(position: number | null) => void>>();
  let closed = false;
  let client: pg.Client | undefined;
  let retry: NodeJS.Timeout | undefined;

  const connectOnce = async () => {
    const next = new pg.Client({ connectionString });
    // Until it is listening, a failure is reported by the rejected promise alone.
    const ignore = () => {};
    next.on("error", ignore);
    try {
      await next.connect();
      await next.query(`LISTEN ${CHANNEL}`);
    } catch (error) {
      void next.end().catch(ignore);
      throw error;
    }
    if (closed) return void next.end().catch(ignore);
    let lost = false;
    const onLost = () => {
      if (lost) return;
      lost = true;
      void next.end().catch(ignore);
      if (!closed) reconnect(100);
    };
    next.on("error", onLost);
    next.on("end", onLost);
    next.on("notification", ({ channel, payload }) => {
      if (channel !== CHANNEL || payload === undefined) return;
      const { position, boards } = JSON.parse(payload) as Announcement;
      for (const board of boards) for (const listener of subscribers.get(board) ?? []) listener(position);
    });
    client = next;
  };
  const reconnect = (delay: number) => {
    retry = setTimeout(() => {
      connectOnce().then(
        () => {
          for (const listeners of subscribers.values()) for (const listener of listeners) listener(null);
        },
        () => {
          if (!closed) reconnect(Math.min(delay * 2, 5_000));
        },
      );
    }, delay);
  };

  await connectOnce();
  return {
    subscribe(boardId, listener) {
      const listeners = subscribers.get(boardId) ?? new Set();
      subscribers.set(boardId, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) subscribers.delete(boardId);
      };
    },
    async close() {
      closed = true;
      clearTimeout(retry);
      await client?.end().catch(() => {});
    },
  };
}

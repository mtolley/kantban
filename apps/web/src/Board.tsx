import { useEffect, useRef, useState, type DragEvent } from "react";
import { api, currentToken, type Board, type Card, type Column, type State } from "./api.ts";
import { useSigned } from "./App.tsx";
import { dropBefore, duration, median } from "./format.ts";
import { watchBoard } from "./live.ts";
import { canIn } from "./rights.ts";
import { navigate, withQuery } from "./router.tsx";
import { Field, InlineForm, Problem, text, useAct, useLoad } from "./ui.tsx";

const STATES: State[] = ["Not Started", "In Progress", "Done"];

export function BoardPage({ boardId }: { boardId: string }) {
  const { session, organizations } = useSigned();
  const board = useLoad(() => api.board(boardId), `board:${boardId}`);
  const metrics = useLoad(() => api.boardMetrics(boardId), `metrics:${boardId}`);
  const [live, setLive] = useState(false);
  const [ended, setEnded] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const act = useAct();
  const reload = useRef(() => {});
  reload.current = () => {
    void board.reload();
    void metrics.reload();
  };

  useEffect(() => {
    const token = currentToken();
    if (token === null) return;
    setEnded(false);
    return watchBoard(boardId, token, () => reload.current(), () => setEnded(true), setLive);
  }, [boardId]);
  // Refreshed while it is open: the next change anyone makes is shown without asking.
  useEffect(() => {
    const again = () => reload.current();
    window.addEventListener("kantban:changed", again);
    return () => window.removeEventListener("kantban:changed", again);
  }, []);

  if (ended) return <div className="page-pad"><p className="note">You can no longer see this Board. Ask an administrator of its Organization if you still need it.</p></div>;
  if (board.data === undefined) return <div className="page-pad"><Problem message={board.error === undefined ? undefined : "This Board doesn't exist, or you can't see it."} /></div>;
  const b = board.data;
  const can = canIn(session, organizations, b.organizationId);
  const m = metrics.data;
  const typicalCycle = m === undefined ? null : median(m.cycleTimesMs);
  const over = b.wipLimit !== null && b.inProgress > b.wipLimit;

  return (
    <div className="board">
      <header className="board-head">
        <div className="spread">
          <div>
            <h1>{b.name}</h1>
            <p className="muted">
              {b.levelName} Board of {b.organizationName}
            </p>
          </div>
          <div className="row">
            <span className={live ? "live" : "live off"}>{live ? "Live" : "Reconnecting…"}</span>
            {can.manageBoards && (
              <button className="button" onClick={() => setConfiguring(!configuring)} aria-expanded={configuring}>
                {configuring ? "Close settings" : "Board settings"}
              </button>
            )}
          </div>
        </div>
        <dl className="figures" aria-label="Flow over the last 30 days">
          <div className="figure">
            <dt>In Progress now</dt>
            <dd className={over ? "over" : undefined}>
              {b.inProgress}
              {b.wipLimit !== null && ` of ${b.wipLimit}`}
            </dd>
          </div>
          <div className="figure">
            <dt>Done in 30 days</dt>
            <dd>{m?.throughput ?? "–"}</dd>
          </div>
          <div className="figure">
            <dt>Typical Cycle Time</dt>
            <dd>{typicalCycle === null ? "–" : duration(typicalCycle)}</dd>
          </div>
          <div className="figure">
            <dt>Breaches in 30 days</dt>
            <dd className={m !== undefined && m.breaches > 0 ? "over" : undefined}>{m?.breaches ?? "–"}</dd>
          </div>
          <div className="figure">
            <dt>Open Dependencies</dt>
            <dd>{m?.openDependencyAgesMs.length ?? "–"}</dd>
          </div>
        </dl>
        {configuring && <BoardSettings board={b} onChanged={() => reload.current()} />}
      </header>
      <Columns board={b} canContribute={can.contribute} act={act} reload={() => reload.current()} />
    </div>
  );
}

type Hover = { columnId: string; beforeId: string | null };

function Columns({ board, canContribute, act, reload }: { board: Board; canContribute: boolean; act: ReturnType<typeof useAct>; reload: () => void }) {
  const [dragging, setDragging] = useState<string | undefined>();
  const [hover, setHover] = useState<Hover | undefined>();
  // What the person just did, shown at once; replaced by the server's answer when it arrives.
  const [optimistic, setOptimistic] = useState<Board | undefined>();
  useEffect(() => setOptimistic(undefined), [board]);
  const shown = optimistic ?? board;

  const over = (event: DragEvent<HTMLElement>, column: Column) => {
    if (dragging === undefined) return;
    event.preventDefault();
    const cards = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-card]")]
      .filter((el) => el.dataset.card !== dragging)
      .map((el) => ({ id: el.dataset.card!, middle: el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 }));
    const beforeId = dropBefore(event.clientY, cards);
    if (hover?.columnId !== column.id || hover.beforeId !== beforeId) setHover({ columnId: column.id, beforeId });
  };
  const drop = async (column: Column) => {
    const [id, target] = [dragging, hover];
    setDragging(undefined);
    setHover(undefined);
    if (id === undefined || target === undefined) return;
    const from = board.columns.find((c) => c.workItems.some((w) => w.id === id))!;
    const card = from.workItems.find((w) => w.id === id)!;
    const order = from.workItems.map((w) => w.id);
    const unchanged = from.id === column.id && (order[order.indexOf(id) + 1] ?? null) === target.beforeId;
    if (unchanged) return;
    setOptimistic({
      ...board,
      columns: board.columns.map((c) => {
        const rest = c.workItems.filter((w) => w.id !== id);
        if (c.id !== column.id) return { ...c, workItems: rest };
        const at = target.beforeId === null ? rest.length : rest.findIndex((w) => w.id === target.beforeId);
        return { ...c, workItems: [...rest.slice(0, at), { ...card, state: c.state }, ...rest.slice(at)] };
      }),
    });
    await act(() => (from.id === column.id ? api.reorder(id, target.beforeId) : api.move(id, column.id, target.beforeId ?? undefined)));
    setOptimistic(undefined);
    reload();
  };

  return (
    <div className="columns">
      {shown.columns.map((column) => (
        <section
          key={column.id}
          className={`column${hover?.columnId === column.id ? " target" : ""}`}
          data-state={column.state}
          aria-label={`${column.name}, ${column.state}`}
          onDragOver={(event) => over(event, column)}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(undefined);
          }}
          onDrop={() => void drop(column)}
        >
          <header className="column-head">
            <div className="spread">
              <h2>{column.name}</h2>
              <span className={`count${column.wipLimit !== null && column.workItems.length > column.wipLimit ? " over" : ""}`}>
                {column.workItems.length}
                {column.wipLimit !== null && ` of ${column.wipLimit}`}
              </span>
            </div>
            <Slots count={column.workItems.length} limit={column.wipLimit} />
          </header>
          <div className="cards">
            {column.workItems.map((card) => (
              <CardView
                key={card.id}
                card={card}
                draggable={canContribute}
                dragging={dragging === card.id}
                dropAbove={hover?.columnId === column.id && hover.beforeId === card.id}
                onDragStart={() => setDragging(card.id)}
                onDragEnd={() => {
                  setDragging(undefined);
                  setHover(undefined);
                }}
              />
            ))}
          </div>
          {canContribute && (
            <form
              className="add-card"
              onSubmit={(event) => {
                event.preventDefault();
                const input = event.currentTarget.elements.namedItem("title") as HTMLInputElement;
                const title = input.value.trim();
                if (title === "") return;
                input.value = "";
                void act(() => api.addWorkItem(board.id, column.id, title)).then(reload);
              }}
            >
              <input type="text" name="title" placeholder={`Add a ${board.levelName || "Work Item"}`} aria-label={`Add a ${board.levelName || "Work Item"} to ${column.name}`} />
            </form>
          )}
        </section>
      ))}
    </div>
  );
}

/** One slot per Work Item. With a WIP Limit, the free slots show too, and anything past the limit is marked. */
function Slots({ count, limit }: { count: number; limit: number | null }) {
  const CAP = 36;
  const shown = Math.min(Math.max(count, limit ?? 0), CAP);
  const slots = [];
  for (let i = 0; i < shown; i++) {
    if (limit !== null && i === limit) slots.push(<i key="limit" className="limit" />);
    slots.push(<i key={i} className={i >= count ? "free" : limit !== null && i >= limit ? "over" : undefined} />);
  }
  return (
    <div className="slots" aria-hidden="true">
      {slots}
      {count > CAP && <span className="more">+{count - CAP}</span>}
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");

function CardView({ card, draggable, dragging, dropAbove, onDragStart, onDragEnd }: { card: Card; draggable: boolean; dragging: boolean; dropAbove: boolean; onDragStart: () => void; onDragEnd: () => void }) {
  return (
    <button
      className={`card${dragging ? " dragging" : ""}${dropAbove ? " drop-above" : ""}`}
      data-card={card.id}
      draggable={draggable}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", card.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onClick={() => navigate(withQuery("item", card.id))}
    >
      {card.parent !== null && <span className="parent">{card.parent.title}</span>}
      <span className="title">{card.title}</span>
      {(card.ageMs !== null || card.openDependencies > 0 || card.neededBy > 0 || card.reopens > 0 || card.owners.length > 0) && (
        <span className="meta">
          {card.ageMs !== null && <span className="flag age">{duration(card.ageMs)}</span>}
          {card.openDependencies > 0 && <span className="flag waiting">Waiting on {card.openDependencies}</span>}
          {card.neededBy > 0 && <span className="flag">Needed by {card.neededBy}</span>}
          {card.reopens > 0 && <span>Reopened {card.reopens === 1 ? "once" : `${card.reopens} times`}</span>}
          {card.owners.length > 0 && (
            <span className="owners">
              {card.owners.map((o) => (
                <span key={o.id} className="owner" title={o.name}>
                  {initials(o.name)}
                </span>
              ))}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

const limitOf = (value: string): number | null => (value.trim() === "" ? null : Math.max(0, Math.floor(Number(value))));

function BoardSettings({ board, onChanged }: { board: Board; onChanged: () => void }) {
  const act = useAct();
  const run = async (action: () => Promise<unknown>, done?: string) => {
    const ok = await act(action, done);
    if (ok) onChanged();
    return ok;
  };
  const shift = (index: number, by: number) => {
    const ids = board.columns.map((c) => c.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + by, 0, moved!);
    return run(() => api.reorderColumns(board.id, ids));
  };
  return (
    <section className="stack" aria-label="Board settings">
      <InlineForm action="Set Board limit" onSubmit={(form) => run(() => api.setBoardWipLimit(board.id, limitOf(text(form, "limit"))), "Board WIP Limit saved")}>
        <Field label="WIP Limit on Work Items In Progress" hint="Leave empty for no limit. Going over is allowed and recorded as a Breach.">
          <input type="number" name="limit" min={0} defaultValue={board.wipLimit ?? ""} />
        </Field>
      </InlineForm>
      <table>
        <thead>
          <tr>
            <th>Column</th>
            <th>State</th>
            <th>WIP Limit</th>
            <th>Order</th>
            <th>Remove, moving its Work Items to</th>
          </tr>
        </thead>
        <tbody>
          {board.columns.map((column, index) => {
            const sameState = board.columns.filter((c) => c.id !== column.id && c.state === column.state);
            return (
              <tr key={column.id}>
                <td>
                  <input
                    type="text"
                    aria-label={`Name of ${column.name}`}
                    defaultValue={column.name}
                    onBlur={(event) => {
                      const name = event.currentTarget.value.trim();
                      if (name !== "" && name !== column.name) void run(() => api.renameColumn(column.id, name));
                    }}
                  />
                </td>
                <td>
                  <select
                    aria-label={`State of ${column.name}`}
                    value={column.state}
                    disabled={column.workItems.length > 0}
                    title={column.workItems.length > 0 ? "A Column's State can change only while it is empty" : undefined}
                    onChange={(event) => void run(() => api.remapColumn(column.id, event.currentTarget.value as State))}
                  >
                    {STATES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    aria-label={`WIP Limit of ${column.name}`}
                    defaultValue={column.wipLimit ?? ""}
                    onBlur={(event) => {
                      const limit = limitOf(event.currentTarget.value);
                      if (limit !== column.wipLimit) void run(() => api.setColumnWipLimit(column.id, limit));
                    }}
                  />
                </td>
                <td>
                  <span className="row">
                    <button className="button" disabled={index === 0} onClick={() => void shift(index, -1)} aria-label={`Move ${column.name} left`}>
                      Left
                    </button>
                    <button className="button" disabled={index === board.columns.length - 1} onClick={() => void shift(index, 1)} aria-label={`Move ${column.name} right`}>
                      Right
                    </button>
                  </span>
                </td>
                <td>
                  {sameState.length === 0 ? (
                    <span className="muted small">The only {column.state} Column can't be removed</span>
                  ) : (
                    <select aria-label={`Remove ${column.name}, moving its Work Items to`} value="" onChange={(event) => void run(() => api.removeColumn(column.id, event.currentTarget.value), `${column.name} removed`)}>
                      <option value="">Choose a Column…</option>
                      {sameState.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <InlineForm
        action="Add Column"
        onSubmit={(form) => run(() => api.addColumn(board.id, text(form, "name"), text(form, "state") as State, board.columns.length), "Column added")}
      >
        <Field label="New Column">
          <input type="text" name="name" required />
        </Field>
        <Field label="State">
          <select name="state" defaultValue="In Progress">
            {STATES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </Field>
      </InlineForm>
    </section>
  );
}

import { useEffect, useState } from "react";
import { api, type HistoryEntry, type Linked, type Summary, type WorkItem } from "./api.ts";
import { useSigned } from "./App.tsx";
import { dateTime, duration } from "./format.ts";
import { canIn } from "./rights.ts";
import { Link, navigate, withQuery } from "./router.tsx";
import { Problem, StateMark, useAct, useLoad } from "./ui.tsx";

const open = (id: string) => withQuery("item", id);

/** A Work Item, opened beside whatever the person was looking at. */
export function WorkItemPanel({ workItemId }: { workItemId: string }) {
  const item = useLoad(() => api.workItem(workItemId), `item:${workItemId}`);
  const close = () => navigate(withQuery("item", null));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="drawer-veil" onClick={(event) => event.target === event.currentTarget && close()}>
      <aside className="drawer stack-lg" role="dialog" aria-modal="true" aria-label="Work Item">
        <div className="spread">
          <span className="muted">{item.data?.level}</span>
          <button className="button" onClick={close}>
            Close
          </button>
        </div>
        {item.data === undefined ? (
          <Problem message={item.error === undefined ? undefined : "This Work Item doesn't exist, or you can't see it."} />
        ) : (
          <Body item={item.data} reload={item.reload} close={close} />
        )}
      </aside>
    </div>
  );
}

function Body({ item, reload, close }: { item: WorkItem; reload: () => Promise<void>; close: () => void }) {
  const { session, organizations } = useSigned();
  const act = useAct();
  const d = item.details;
  const can = d === null ? undefined : canIn(session, organizations, d.organizationId);
  const editable = can?.contribute === true && d?.archived === false;
  /** Runs a change, then shows its effect here and on the Board behind. */
  const change = async (action: () => Promise<unknown>, done?: string) => {
    const ok = await act(action, done);
    if (ok) {
      await reload();
      window.dispatchEvent(new Event("kantban:changed"));
    }
    return ok;
  };
  const m = item.metrics;

  return (
    <>
      <div className="stack">
        {editable ? (
          <EditableTitle key={item.title} title={item.title} onSave={(title) => change(() => api.edit(item.id, { title }))} />
        ) : (
          <h1>{item.title}</h1>
        )}
        <div className="row">
          <StateMark state={item.state} />
          {d !== null && (
            <span className="muted">
              on <Link to={`/boards/${encodeURIComponent(d.boardId)}`}>{d.boardName}</Link>
            </span>
          )}
          {d?.archived === true && <span className="flag">Archived</span>}
          <Link to={`/work-items/${encodeURIComponent(item.id)}/tree`}>Open the tree</Link>
        </div>
        {d === null && <p className="note">You can see a summary of this Work Item because it is above or below work you can see. Its details belong to a Board you can't see.</p>}
      </div>

      <dl className="figures">
        {m.ageMs !== null && (
          <div className="figure">
            <dt>Age</dt>
            <dd>{duration(m.ageMs)}</dd>
          </div>
        )}
        {m.cycleTimeMs !== null && (
          <div className="figure">
            <dt>Cycle Time</dt>
            <dd>{duration(m.cycleTimeMs)}</dd>
          </div>
        )}
        <div className="figure">
          <dt>Reopens</dt>
          <dd>{m.reopens}</dd>
        </div>
        <div className="figure">
          <dt>Open Dependencies</dt>
          <dd className={m.openDependencyAgesMs.length > 0 ? "over" : undefined}>
            {m.openDependencyAgesMs.length}
            {m.openDependencyAgesMs.length > 0 && <span className="small muted"> oldest {duration(Math.max(...m.openDependencyAgesMs))}</span>}
          </dd>
        </div>
      </dl>

      {d !== null && (
        <>
          {editable && item.children.length === 0 && <MoveTo item={item} change={change} />}
          {editable ? (
            <Description key={d.description} description={d.description} onSave={(description) => change(() => api.edit(item.id, { description }), "Description saved")} />
          ) : (
            d.description !== "" && <p style={{ whiteSpace: "pre-wrap" }}>{d.description}</p>
          )}
          <Owners item={item} editable={editable} change={change} />
        </>
      )}

      <section className="section">
        <h2>Parent</h2>
        {item.parent === null ? <p className="muted">None.</p> : <SummaryList items={[item.parent]} onRemove={editable ? () => void change(() => api.setParent(item.id, null)) : undefined} />}
        {editable && d !== null && <ParentPicker item={item} change={change} />}
      </section>

      {item.children.length > 0 && (
        <section className="section">
          <h2>Children</h2>
          <p className="muted small">Its State follows theirs: Done when all are Done, In Progress once any has started.</p>
          <SummaryList items={item.children} />
        </section>
      )}

      {d !== null && (
        <section className="section">
          <h2>Dependencies</h2>
          <Dependencies title="Waiting on" links={d.waitingOn} onRemove={editable ? (id) => void change(() => api.removeDependency(id)) : undefined} />
          <Dependencies title="Needed by" links={d.neededBy} />
          {editable && (
            <Picker label="Add something this is waiting on" exclude={[item.id, ...d.waitingOn.flatMap((l) => l.workItem?.id ?? [])]} onPick={(other) => change(() => api.addDependency(item.id, other.id))} />
          )}
        </section>
      )}

      {d !== null && <History key={`${item.id}:${item.state}:${item.title}`} workItemId={item.id} />}

      {editable && d !== null && (
        <section className="section">
          <h2>Move it elsewhere</h2>
          <HandOver item={item} change={change} />
          <div>
            <button
              className="button danger"
              onClick={() => {
                if (window.confirm("Archive this Work Item? It leaves its Board and all metrics, its children are detached, and it can't be brought back.")) {
                  void change(() => api.archive(item.id), "Archived").then((ok) => ok && close());
                }
              }}
            >
              Archive
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function EditableTitle({ title, onSave }: { title: string; onSave: (title: string) => Promise<boolean> }) {
  const [value, setValue] = useState(title);
  return (
    <input
      type="text"
      aria-label="Title"
      style={{ fontSize: "var(--step-2)", fontWeight: 600 }}
      value={value}
      onChange={(event) => setValue(event.currentTarget.value)}
      onBlur={() => {
        const next = value.trim();
        if (next === "") setValue(title);
        else if (next !== title) void onSave(next);
      }}
      onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
    />
  );
}

function Description({ description, onSave }: { description: string; onSave: (description: string) => Promise<boolean> }) {
  const [value, setValue] = useState(description);
  return (
    <div className="stack">
      <textarea aria-label="Description" placeholder="Describe the work" value={value} onChange={(event) => setValue(event.currentTarget.value)} />
      {value !== description && (
        <div>
          <button className="button primary" onClick={() => void onSave(value)}>
            Save description
          </button>
        </div>
      )}
    </div>
  );
}

type Change = (action: () => Promise<unknown>, done?: string) => Promise<boolean>;

/** The keyboard's way to move a Work Item: the same command as dragging its card. */
function MoveTo({ item, change }: { item: WorkItem; change: Change }) {
  const board = useLoad(() => api.board(item.details!.boardId), `board-for:${item.details!.boardId}`);
  if (board.data === undefined) return null;
  return (
    <label className="field">
      Column
      <select value={item.details!.columnId} onChange={(event) => void change(() => api.move(item.id, event.currentTarget.value))}>
        {board.data.columns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.state})
          </option>
        ))}
      </select>
    </label>
  );
}

function Owners({ item, editable, change }: { item: WorkItem; editable: boolean; change: Change }) {
  const members = useLoad(api.members, "members");
  const owners = item.details!.owners;
  const others = (members.data ?? []).filter((m) => !owners.some((o) => o.id === m.id));
  return (
    <section className="section">
      <h2>Owners</h2>
      {owners.length === 0 ? (
        <p className="muted">Nobody yet.</p>
      ) : (
        <ul className="list">
          {owners.map((o) => (
            <li key={o.id}>
              <span className="grow">{o.name}</span>
              {editable && (
                <button className="button quiet" onClick={() => void change(() => api.removeOwner(item.id, o.id))}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && others.length > 0 && (
        <select aria-label="Add an Owner" value="" onChange={(event) => void change(() => api.addOwner(item.id, event.currentTarget.value))}>
          <option value="">Add an Owner…</option>
          {others.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      )}
    </section>
  );
}

function SummaryList({ items, onRemove }: { items: Summary[]; onRemove?: (() => void) | undefined }) {
  return (
    <ul className="list">
      {items.map((s) => (
        <li key={s.id}>
          <span className="grow">
            <Link to={open(s.id)}>{s.title}</Link> <span className="muted small">{s.level}</span>
          </span>
          <StateMark state={s.state} />
          {onRemove !== undefined && (
            <button className="button quiet" onClick={onRemove}>
              Remove
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Dependencies({ title, links, onRemove }: { title: string; links: Linked[]; onRemove?: ((id: string) => void) | undefined }) {
  if (links.length === 0) return null;
  return (
    <div className="stack">
      <h3>{title}</h3>
      <ul className="list">
        {links.map((l) => (
          <li key={l.id}>
            <span className="grow">{l.workItem === null ? <span className="muted">A Work Item you can't see</span> : <Link to={open(l.workItem.id)}>{l.workItem.title}</Link>}</span>
            {l.workItem !== null && <StateMark state={l.workItem.state} />}
            <span className={l.open ? "flag waiting" : "muted"}>{l.open ? "Open" : "Closed"}</span>
            {onRemove !== undefined && (
              <button className="button quiet" onClick={() => onRemove(l.id)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Finds a Work Item by title among those the person can see. */
function Picker({ label, levelId, exclude, onPick }: { label: string; levelId?: string; exclude: string[]; onPick: (item: Summary) => Promise<boolean> }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<(Summary & { boardName: string })[] | undefined>();
  useEffect(() => {
    if (search.trim() === "") return setResults(undefined);
    let current = true;
    const timer = setTimeout(() => {
      api.search(search.trim(), levelId).then(
        (found) => current && setResults(found.filter((f) => !exclude.includes(f.id))),
        () => current && setResults([]),
      );
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search, levelId, exclude.join(",")]);
  return (
    <div className="stack">
      <label className="field">
        {label}
        <input type="search" placeholder="Search by title" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
      </label>
      {results !== undefined && (
        <div className="results">
          {results.length === 0 ? (
            <p className="muted" style={{ padding: "0.4rem 0.6rem" }}>
              Nothing you can see matches.
            </p>
          ) : (
            results.map((r) => (
              <button key={r.id} onClick={() => void onPick(r).then((ok) => ok && setSearch(""))}>
                <span>{r.title}</span>
                <span className="muted small">
                  {r.level} on {r.boardName}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function ParentPicker({ item, change }: { item: WorkItem; change: Change }) {
  const { organizations } = useSigned();
  const organization = organizations.find((o) => o.id === item.details!.organizationId);
  const board = organization?.boards.find((b) => b.id === item.details!.boardId);
  const index = organization?.levels.findIndex((l) => l.id === board?.levelId) ?? -1;
  const above = index > 0 ? organization!.levels[index - 1] : undefined;
  if (above === undefined) return null;
  return <Picker label={`${item.parent === null ? "Give it" : "Change to"} a parent ${above.name}`} levelId={above.id} exclude={item.parent === null ? [] : [item.parent.id]} onPick={(parent) => change(() => api.setParent(item.id, parent.id))} />;
}

function HandOver({ item, change }: { item: WorkItem; change: Change }) {
  const { organizations } = useSigned();
  const all = organizations.flatMap((o) => o.boards.map((b) => ({ ...b, organizationName: o.name })));
  const levelId = all.find((b) => b.id === item.details!.boardId)?.levelId;
  const others = all.filter((b) => b.levelId === levelId && b.id !== item.details!.boardId);
  if (others.length === 0) return null;
  return (
    <label className="field">
      Hand over to another {item.level} Board
      <select value="" onChange={(event) => void change(() => api.handOver(item.id, event.currentTarget.value), "Handed over")}>
        <option value="">Choose a Board…</option>
        {others.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name} ({b.organizationName})
          </option>
        ))}
      </select>
    </label>
  );
}

const position = (p: unknown) => (p as { state?: string } | undefined)?.state ?? "";
/** One History entry in words. Unknown kinds fall back to their name, so nothing is ever hidden. */
function describe(entry: HistoryEntry): string {
  const c = entry.change;
  switch (entry.kind) {
    case "workItemAdded":
      return `added it as ${position(c.to)}`;
    case "workItemMoved":
      return `${c.derived === true ? "its children moved it" : "moved it"} from ${position(c.from)} to ${position(c.to)}`;
    case "workItemEdited":
      return `changed its ${[c.title !== undefined && "title", c.description !== undefined && "description"].filter(Boolean).join(" and ")}`;
    case "workItemReordered":
      return "changed its place in the queue";
    case "workItemReparented":
      return c.to === null ? "removed its parent" : "gave it a parent";
    case "workItemArchived":
      return "archived it";
    case "ownerAdded":
      return "added an Owner";
    case "ownerRemoved":
      return "removed an Owner";
    case "dependencyAdded":
      return "added a Dependency";
    case "dependencyRemoved":
      return "removed a Dependency";
    default:
      return entry.kind;
  }
}

function History({ workItemId }: { workItemId: string }) {
  const [shown, setShown] = useState(false);
  const history = useLoad(() => (shown ? api.history(workItemId) : Promise.resolve([] as HistoryEntry[])), `history:${workItemId}:${shown}`);
  return (
    <section className="section">
      <div className="spread">
        <h2>History</h2>
        <button className="button quiet" onClick={() => setShown(!shown)} aria-expanded={shown}>
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {shown && <Problem message={history.error} />}
      {shown && history.data !== undefined && (
        <ul className="list history">
          {[...history.data].reverse().map((h) => (
            <li key={h.position}>
              <span className="grow">
                {h.actor.name} {describe(h)}
              </span>
              <span className="muted small">{dateTime(h.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

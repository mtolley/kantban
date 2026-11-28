import { api, type TreeNode } from "./api.ts";
import { duration } from "./format.ts";
import { Link, withQuery } from "./router.tsx";
import { Problem, StateMark, useLoad } from "./ui.tsx";

const leaves = (node: TreeNode): TreeNode[] => (node.children.length === 0 ? [node] : node.children.flatMap(leaves));

/** A Work Item and everything below it that the person may see: the portfolio manager's drill-down. */
export function TreePage({ workItemId }: { workItemId: string }) {
  const tree = useLoad(() => api.tree(workItemId), `tree:${workItemId}`);
  if (tree.data === undefined) return <div className="page-pad"><Problem message={tree.error === undefined ? undefined : "This Work Item doesn't exist, or you can't see it."} /></div>;
  return (
    <div className="page-pad stack-lg">
      <div className="stack">
        <h1>{tree.data.title}</h1>
        <p className="muted">Everything beneath this {tree.data.level} that you can see. Each bar shows how much of the work at the lowest Level is Done and In Progress.</p>
      </div>
      <ul className="tree">
        <Node node={tree.data} />
      </ul>
    </div>
  );
}

function Node({ node }: { node: TreeNode }) {
  const below = node.children.length === 0 ? [] : leaves(node);
  const share = (state: string) => (below.length === 0 ? 0 : (100 * below.filter((l) => l.state === state).length) / below.length);
  return (
    <li>
      <div className="node">
        <span className="title">
          <Link to={withQuery("item", node.id)}>{node.title}</Link> <span className="muted small">{node.level}</span>
        </span>
        {below.length > 0 && (
          <span className="progress" role="img" aria-label={`${Math.round(share("Done"))}% Done, ${Math.round(share("In Progress"))}% In Progress`}>
            <i className="done" style={{ width: `${share("Done")}%` }} />
            <i className="doing" style={{ width: `${share("In Progress")}%` }} />
          </span>
        )}
        <StateMark state={node.state} />
        {node.ageMs !== null && <span className="flag age">{duration(node.ageMs)}</span>}
        {node.cycleTimeMs !== null && <span className="muted">took {duration(node.cycleTimeMs)}</span>}
        {node.openDependencies > 0 && <span className="flag waiting">Waiting on {node.openDependencies}</span>}
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child) => (
            <Node key={child.id} node={child} />
          ))}
        </ul>
      )}
    </li>
  );
}

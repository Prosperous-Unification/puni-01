import { END, START } from '@langchain/langgraph';
import { findCycles } from '@puni-monorepo/shared-graph';
import type { PuniDescribedRoute } from './contract';
import { PuniWorkflowGraphUnsound } from './failures';
import type { PuniGraphTaskMetadata } from './graph-tasks';

function reachedFrom(origin: string, next: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const reached = new Set([origin]);
  const pending = [origin];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const to of next.get(id) ?? []) {
      if (reached.has(to)) continue;
      reached.add(to);
      pending.push(to);
    }
  }
  return reached;
}

function successorsOf(
  routes: readonly PuniDescribedRoute[],
  keep: (route: PuniDescribedRoute) => boolean,
  key: 'from' | 'to',
): Map<string, Set<string>> {
  const next = new Map<string, Set<string>>();
  for (const route of routes.filter(keep)) {
    const [from, to] = key === 'from' ? [route.from, route.to] : [route.to, route.from];
    next.set(from, (next.get(from) ?? new Set()).add(to));
  }
  return next;
}

/** A task with no route out ends the run, as in LangGraph; an agent task's route to itself is its rounds unless its `then` names it. */
export function judgeGraphShape(read: {
  readonly tasks: ReadonlyMap<string, PuniGraphTaskMetadata>;
  readonly routes: readonly PuniDescribedRoute[];
}): InstanceType<typeof PuniWorkflowGraphUnsound> | undefined {
  const ids = [...read.tasks.keys()].sort();
  const unsound = (flaw: 'unreached' | 'endless' | 'unbounded', tasks: readonly string[]) =>
    new PuniWorkflowGraphUnsound({ details: { flaw, tasks } });
  const forward = reachedFrom(
    START,
    successorsOf(read.routes, () => true, 'from'),
  );
  const unreached = ids.filter((id) => !forward.has(id));
  if (unreached.length > 0) return unsound('unreached', unreached);
  const predecessors = successorsOf(read.routes, () => true, 'to');
  const leaves = ids.filter((id) => !read.routes.some(({ from }) => from === id));
  predecessors.set(END, new Set([...(predecessors.get(END) ?? []), ...leaves]));
  const backward = reachedFrom(END, predecessors);
  const endless = ids.filter((id) => !backward.has(id));
  if (endless.length > 0) return unsound('endless', endless);
  const isUnbounded = (id: string) => {
    const task = read.tasks.get(id);
    return task !== undefined && (task.kind === 'subgraph' || task.visits === undefined);
  };
  const isRounds = (id: string) => {
    const task = read.tasks.get(id);
    return task?.kind === 'agent' && task.thenItself !== true;
  };
  const selfLoop = read.routes.find(
    ({ from, to }) => from === to && isUnbounded(from) && !isRounds(from),
  );
  if (selfLoop !== undefined) return unsound('unbounded', [selfLoop.from]);
  const unbounded = successorsOf(
    read.routes,
    ({ from, to }) => from !== to && isUnbounded(from) && isUnbounded(to),
    'from',
  );
  for (const id of ids.filter(isUnbounded)) unbounded.set(id, unbounded.get(id) ?? new Set());
  const [loop] = findCycles(unbounded);
  return loop === undefined ? undefined : unsound('unbounded', loop);
}

import type { PuniDescribedJoin, PuniDescribedRoute } from './contract';

/** Each entry of `keyed` once, sorted by its key. */
function sortByKey<Value>(keyed: readonly (readonly [string, Value])[]): Value[] {
  return [...new Map(keyed).entries()]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([, value]) => value);
}

/** `routes` with each `from`, `to` and `conditional` once, sorted, the reasons of those it joins kept together. */
export function sortRoutes(routes: readonly PuniDescribedRoute[]): PuniDescribedRoute[] {
  const joined = new Map<string, PuniDescribedRoute>();
  for (const route of routes) {
    const key = `${route.from}\u0000${route.to}\u0000${String(route.conditional)}`;
    const when = [...new Set([...(joined.get(key)?.when ?? []), ...(route.when ?? [])])].sort();
    joined.set(key, { ...route, ...(when.length === 0 ? {} : { when }) });
  }
  return sortByKey([...joined.entries()]);
}

/** The joins of LangGraph's `waitingEdges`, each once, whatever order they and their tasks were declared in. */
export function sortJoins(
  waitingEdges: Iterable<readonly [readonly string[], string]>,
): PuniDescribedJoin[] {
  return sortByKey(
    [...waitingEdges].map(([sources, to]) => {
      const from = [...new Set(sources)].sort();
      return [[to, ...from].join('\u0000'), { from, to }];
    }),
  );
}

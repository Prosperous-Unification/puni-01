import { compareBytes } from '@puni-monorepo/shared-checkout';

/**
 * The strongly connected components of the graph `edges` holds, each vertex's successors by vertex,
 * by Tarjan's algorithm without recursion, so a graph of any size cannot exhaust the
 * stack. A vertex on no cycle is a component of its own.
 */
function stronglyConnectedComponents(edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const index = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let next = 0;
  for (const root of edges.keys()) {
    if (index.has(root)) continue;
    const frames: { vertex: string; successors: Iterator<string> }[] = [];
    const visit = (vertex: string) => {
      index.set(vertex, next);
      lowLink.set(vertex, next);
      next += 1;
      stack.push(vertex);
      onStack.add(vertex);
      frames.push({ vertex, successors: (edges.get(vertex) ?? new Set<string>()).values() });
    };
    visit(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      if (frame === undefined) break;
      const step = frame.successors.next();
      if (step.done !== true) {
        const successor = step.value;
        if (!index.has(successor)) visit(successor);
        else if (onStack.has(successor)) {
          lowLink.set(
            frame.vertex,
            Math.min(lowLink.get(frame.vertex) ?? 0, index.get(successor) ?? 0),
          );
        }
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent !== undefined) {
        lowLink.set(
          parent.vertex,
          Math.min(lowLink.get(parent.vertex) ?? 0, lowLink.get(frame.vertex) ?? 0),
        );
      }
      if (lowLink.get(frame.vertex) === index.get(frame.vertex)) {
        const component: string[] = [];
        let member: string | undefined;
        do {
          member = stack.pop();
          if (member === undefined) break;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.vertex);
        components.push(component);
      }
    }
  }
  return components;
}

/**
 * The cycles of the graph `edges` holds, each vertex's successors by vertex: each set of two or more
 * vertices that can all reach one another, sorted, the sets by their first. A vertex that is its own
 * successor is not one, and every successor must be a vertex.
 */
export function findCycles(
  edges: ReadonlyMap<string, ReadonlySet<string>>,
): readonly (readonly string[])[] {
  return stronglyConnectedComponents(edges)
    .filter((component) => component.length > 1)
    .map((component) => component.sort(compareBytes))
    .sort((left, right) => compareBytes(left[0] ?? '', right[0] ?? ''));
}

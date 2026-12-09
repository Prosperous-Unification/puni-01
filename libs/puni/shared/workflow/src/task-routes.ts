import { Command, Send } from '@langchain/langgraph';
import { PuniTaskRouteUndeclared } from './failures';

/** So the graph's described routes are the only ones a run takes, which its shape checks rely on. */
export function refuseUndeclaredRoute(id: string, to: string, declared: readonly string[]): void {
  if (!declared.includes(to)) {
    throw new PuniTaskRouteUndeclared({ details: { task: id, to, declared } });
  }
}

export function checkedRoutes<Value>(id: string, value: Value, declared: readonly string[]): Value {
  if (!(value instanceof Command)) return value;
  const goto: unknown = value.goto;
  const targets: readonly unknown[] = Array.isArray(goto) ? goto : [goto];
  for (const target of targets) {
    if (target === undefined || target === null) continue;
    const node: unknown = target instanceof Send ? target.node : target;
    const to = typeof node === 'string' ? node : JSON.stringify(node);
    refuseUndeclaredRoute(id, to, declared);
  }
  return value;
}

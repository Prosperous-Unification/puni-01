import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import type { PuniConvergeNode } from './converge-host';

export interface PuniApplyAsk {
  readonly actor: PuniServiceCallActor['kind'];
  // An approval given in advance: today only `converge --apply --yes`.
  readonly given: boolean;
}

export const ownerOnlyNodeType = 'agentproxy';

/**
 * Why `node` may not change; asked by command, workflow steps, controller. A real node is applied
 * only from its inventory's puniManagedFrom, which only the owner commits; agents can push records,
 * so it only catches mistakes. An agentproxy node takes no advance approval and no caller but a
 * person; puni knows one only by `PUNI_ACTOR_KIND`, which agents can set, so the owner's SSH key,
 * reaching the controller only by their agent socket, holds it. `vm test` skips this for its own
 * agentproxy test VM: no person, a play with only test VM keys, reaching only this host.
 */
export function refusalToApply(node: PuniConvergeNode, ask: PuniApplyAsk): string | undefined {
  if (node.isTestMachine) {
    if (node.addressRefusal !== undefined) return node.addressRefusal;
  } else if (!node.puniManaged) {
    return `${node.name} is a real node puni does not manage yet (its inventory gives no puniManagedFrom, or one still to come); only the owner hands a node to puni, by committing puniManagedFrom to the records, and until then it is only previewed`;
  }
  if (node.type === ownerOnlyNodeType) {
    if (ask.given) {
      return `${node.name} is an ${ownerOnlyNodeType} node, which only the owner applies, after reading its preview; an approval given in advance (--yes) is refused`;
    }
    if (ask.actor !== 'person') {
      return `${node.name} is an ${ownerOnlyNodeType} node, which only the owner applies, and the caller is not a person (${ask.actor})`;
    }
  }
  return undefined;
}

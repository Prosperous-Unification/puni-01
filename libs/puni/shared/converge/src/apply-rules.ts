import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import type { PuniConvergeNode } from './converge-host';

export interface PuniApplyAsk {
  readonly actor: PuniServiceCallActor['kind'];
  // An approval given in advance: today only `converge --apply --yes`.
  readonly given: boolean;
}

export const ownerOnlyNodeType = 'agentproxy';

/**
 * Why `node` may not be changed: asked by the command, the workflow at each step and the controller.
 * A real node is applied only from its inventory's puniManagedFrom, which only the owner commits; agents can push records,
 * so this catches mistakes only. An agentproxy node takes no approval given in advance and no caller
 * but a person; puni knows a person only by `PUNI_ACTOR_KIND`, which an agent can set, so what holds
 * it is the owner's SSH key, reaching the controller only through the owner's agent socket.
 * `puni dash ops vm test` does not ask this: it applies an agentproxy test VM it started itself, with
 * no person, through a play that mounts only the test VMs' keys and reaches only this host.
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

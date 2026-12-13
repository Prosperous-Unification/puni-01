import { isAbsolute, resolve } from 'node:path';
import type { PuniConvergeTarget } from '@puni-monorepo/shared-converge';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { PuniWorkflowInputInvalid } from './failures';

/** Resolves the node and inventory of a converge run and anchors its vars file to the workspace. */
export function convergeTargetOf(
  inputs: Readonly<Record<string, string>>,
  env: PuniServiceCallEnv,
): PuniConvergeTarget {
  const node = (inputs['node'] ?? '').trim();
  if (node === '')
    throw new PuniWorkflowInputInvalid({ details: { reason: 'the input node is missing' } });
  const inventory = inputs['inventory'] ?? 'records';
  if (inventory !== 'records' && inventory !== 'test-vms') {
    throw new PuniWorkflowInputInvalid({
      details: {
        reason: `the input inventory is ${inventory}, which is neither records nor test-vms`,
      },
    });
  }
  const cwd = env.workspace.root;
  const given = inputs['vars'];
  const vars =
    given === undefined || given === ''
      ? undefined
      : isAbsolute(given)
        ? given
        : resolve(cwd, given);
  return { node, inventory, cwd, ...(vars === undefined ? {} : { vars }) };
}

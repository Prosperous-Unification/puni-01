import { resolve } from 'node:path';
import { type } from 'arktype';
import { PuniWorkflowInputInvalid } from './failures';
import type { PuniConvergenceReceipt } from './converge-receipt';

const legacyAnswer = type({
  status: "'done'",
  runId: /^[0-9a-f-]{36}$/u,
  outputs: {
    commit: /^[0-9a-f]{40}$/u,
    previewedAt: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u,
    previewed: { digest: /^[0-9a-f]{64}$/u },
    approved: /^[0-9a-f]{64}$/u,
    applied: { changed: 'string[]' },
    verified: { changed: 'string[]', recapChanged: '0', 'failed?': 'undefined' },
  },
});

function refuse(reason: string): never {
  throw new PuniWorkflowInputInvalid({ details: { reason } });
}

function receiptOf(
  value: unknown,
  node: string | undefined,
  inventory: string | undefined,
): PuniConvergenceReceipt {
  const answer = legacyAnswer(value);
  if (answer instanceof type.errors)
    return refuse(`the answer is not a completed converge run: ${answer.summary}`);
  const { runId, outputs } = answer;
  if (outputs.approved !== outputs.previewed.digest || outputs.verified.changed.length !== 0) {
    return refuse('the saved answer does not verify the approved preview');
  }
  if (!Number.isFinite(Date.parse(outputs.previewedAt)))
    return refuse('the saved answer names no valid preview time');
  if (node === undefined || !/^[a-z][a-z0-9-]*$/u.test(node))
    return refuse('node must be an inventory name');
  if (inventory !== 'records' && inventory !== 'test-vms') {
    return refuse('inventory must say records or test-vms');
  }
  return {
    schema: 'puni.convergence/1',
    run: runId,
    node,
    inventory,
    revision: outputs.commit,
    previewedAt: outputs.previewedAt,
    changedTasks: outputs.applied.changed.length,
    verificationChangedTasks: 0,
  };
}

/** Reads only the earlier CLI's completed answer and requires a verified, approved apply. */
export function readLegacyReceipt(
  files: { readText(path: string): string },
  root: string,
  answer: string,
  inputs: Readonly<Record<string, string>>,
): PuniConvergenceReceipt {
  const parsed: unknown = JSON.parse(files.readText(resolve(root, answer)));
  return receiptOf(parsed, inputs['node'], inputs['inventory']);
}

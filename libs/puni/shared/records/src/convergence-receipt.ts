import { type } from 'arktype';
import { countFromZeroSchemaText } from './document-parts';

export const convergenceReceiptSchemaName = 'puni.assessment/5';

/** The public evidence of a verified convergence. Play output and connection details stay in its run. */
export const convergenceReceiptSchema = type({
  '+': 'reject',
  schema: `'${convergenceReceiptSchemaName}'`,
  run: /^[0-9a-f-]{36}$/u,
  node: /^[a-z][a-z0-9-]*$/u,
  inventory: "'records' | 'test-vms'",
  revision: /^[0-9a-f]{40}$/u,
  previewedAt: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u,
  changedTasks: countFromZeroSchemaText,
  verificationChangedTasks: '0',
});

export type PuniConvergenceReceipt = typeof convergenceReceiptSchema.infer;

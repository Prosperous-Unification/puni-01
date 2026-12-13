import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import {
  authorOf,
  convergenceReceiptSchemaName,
  type PuniConvergenceReceipt,
  readRecordBody,
  type PuniRecordsCatalog,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { blockTask, createTask, type PuniGraphChannelsState } from '@puni-monorepo/shared-workflow';
import { requireKept } from './closing';
import {
  checkSavedRecord,
  publishCheckedRecord,
  recordsRepository,
  type PuniRecordPublicationSdk,
} from './record-publication';

type PuniConvergeReceiptSdk = PuniRecordPublicationSdk & {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly recordsCatalog: PuniRecordsCatalog;
};

function saveReceipt(
  puni: PuniConvergeReceiptSdk,
  receipt: PuniConvergenceReceipt,
  env: PuniServiceCallEnv,
) {
  const checkedOut = puni.checkoutRegistry.locate(env.workspace.root);
  const records = puni.checkoutRegistry.resolve(checkedOut, 'system-records');
  const repository = recordsRepository(puni, records.root);
  const title = `Verified node convergence ${receipt.run}`;
  const body = `# ${title}\n\n\`\`\`json puni-data\n${JSON.stringify(receipt, null, 2)}\n\`\`\`\n`;
  const earlier = { ...receipt, schema: 'puni.convergence/1' };
  const earlierBody = `# ${title}\n\n\`\`\`json\n${JSON.stringify(earlier, null, 2)}\n\`\`\`\n`;
  return puni.remoteRecords.read(records.root, (files) => {
    const existing = puni.recordsCatalog
      .list(files)
      .find(({ kind, path }) => kind === 'assessment' && path.endsWith(`-${receipt.run}.md`));
    const heldBody =
      existing === undefined ? undefined : readRecordBody(files.readText(existing.path))?.trim();
    if (existing !== undefined && heldBody !== body.trim() && heldBody !== earlierBody.trim()) {
      blockTask(`the records default branch already holds a different receipt for ${receipt.run}`);
    }
    const path =
      existing?.path ??
      puni.recordsCatalog.file(files, {
        kind: 'assessment',
        title,
        topics: 'ops,converge',
        summary: 'A node apply verified at its recorded revision.',
        commit: receipt.revision,
        body,
        createdAt: new Date(receipt.previewedAt),
        rules: checkedOut.registry.rulesVersion,
        author: authorOf(env),
      });
    return { filed: { path }, recordText: files.readText(path), repository };
  });
}

/** Preparation and checking can be repeated without running the node's playbook again. */
export function createConvergeReceipt(puni: PuniConvergeReceiptSdk) {
  return {
    save: (receipt: PuniConvergenceReceipt, env: PuniServiceCallEnv) =>
      Promise.resolve().then(() => saveReceipt(puni, receipt, env)),
    check: (state: Parameters<typeof checkSavedRecord>[1], env: PuniServiceCallEnv) =>
      checkSavedRecord(puni, state, env),
    publish: (state: Parameters<typeof publishCheckedRecord>[1], env: PuniServiceCallEnv) =>
      publishCheckedRecord(puni, state, env),
  };
}

export type PuniConvergeReceiptHost = ReturnType<typeof createConvergeReceipt>;

export function verifiedReceiptOf(
  run: string,
  { node, inventory }: Pick<PuniConvergenceReceipt, 'node' | 'inventory'>,
  state: {
    readonly commit?: string | undefined;
    readonly previewedAt?: string | undefined;
    readonly applied?: { readonly changed: readonly string[] } | undefined;
  },
): PuniConvergenceReceipt {
  return {
    schema: convergenceReceiptSchemaName,
    run,
    node,
    inventory,
    revision: requireKept(state.commit, 'applied revision'),
    previewedAt: requireKept(state.previewedAt, 'preview time'),
    changedTasks: requireKept(state.applied, 'apply result').changed.length,
    verificationChangedTasks: 0,
  };
}

export function convergeReceiptTasks<
  State extends PuniGraphChannelsState & Parameters<typeof checkSavedRecord>[1],
>(
  receipt: PuniConvergeReceiptHost,
  receiptOf: (state: State, env: PuniServiceCallEnv) => PuniConvergenceReceipt,
) {
  return {
    save: createTask<State, Awaited<ReturnType<PuniConvergeReceiptHost['save']>>>('receipt', {
      run: (state, env) => receipt.save(receiptOf(state, env), env),
    }),
    check: createTask<State, Awaited<ReturnType<PuniConvergeReceiptHost['check']>>>(
      'receipt-check',
      {
        run: (state, env) => receipt.check(state, env),
      },
    ),
    publish: createTask<State, Awaited<ReturnType<PuniConvergeReceiptHost['publish']>>>('publish', {
      visits: 2,
      run: (state, env) => receipt.publish(state, env),
    }),
  };
}

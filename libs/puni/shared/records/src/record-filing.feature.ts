import { resolve } from 'node:path';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { PuniRecordFiling, PuniRecordsCatalog, PuniRecordsRequirements } from './contract';
import { isRecordRefusal, isRecordValuesRefusal } from './failures';
import { authorOf } from './record-author';

/** A defect's reason ends in `; fix: <remedy>`; what is neither refused nor defective propagates. */
export function createRecordFiling({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
}: Pick<PuniRecordsRequirements, 'checkoutRegistry' | 'checkoutFiles'> & {
  readonly recordsCatalog: PuniRecordsCatalog;
}): PuniRecordFiling {
  const filing: PuniRecordFiling = {
    file(cwd, shape, input, author) {
      try {
        const found = checkoutRegistry.locate(cwd);
        const state = checkoutRegistry.resolve(found, 'system-state');
        const records = checkoutRegistry.resolve(found, 'system-records');
        const commit = checkoutFiles.open(state.root, state.type).readHeadCommit();
        const path = recordsCatalog.file(checkoutFiles.open(records.root, records.type), {
          kind: shape.kind,
          title: input.title,
          topics: input.topics,
          summary: input.summary,
          commit,
          rules: found.registry.rulesVersion,
          body: input.body,
          appendix: input.appendix,
          bodyFile: input.bodyFile === undefined ? undefined : resolve(cwd, input.bodyFile),
          sections: shape.sections,
          supersedes: input.supersedes,
          status: input.status,
          author,
        });
        return { kind: 'filed', path };
      } catch (caught) {
        if (isRecordRefusal(caught)) {
          const repair = isRecordValuesRefusal(caught) ? { repair: 'record-values' as const } : {};
          return { kind: 'refused', reason: caught.message, ...repair };
        }
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason, cause: caught };
      }
    },
    service: (addCommand) => ({
      name: addCommand.request,
      run: ({ input, env }) =>
        Promise.resolve().then(() => {
          const outcome = filing.file(env.workspace.root, addCommand, input, authorOf(env));
          switch (outcome.kind) {
            case 'filed':
              return { output: { path: outcome.path } };
            case 'refused':
              return refuseCall(outcome.reason, undefined, outcome.repair);
            case 'defective':
              return defectCall(outcome.reason, outcome.cause);
          }
        }),
    }),
  };
  return filing;
}

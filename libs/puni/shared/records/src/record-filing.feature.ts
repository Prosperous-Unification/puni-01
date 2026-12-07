import { resolve } from 'node:path';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { PuniRecordFiling, PuniRecordsCatalog, PuniRecordsRequirements } from './contract';
import { refusesRecord, refusesRecordValues } from './failures';
import { authorOf } from './record-author';

/**
 * The {@link PuniRecordFiling}, the one filing path of every `<group> add` command. From the
 * repository holding the nearest `puni.json` it finds the system-state and records checkouts
 * through the registry, reads the system-state `HEAD` commit, and files the record there through
 * the records catalog, which dates it. A value or body the records schema refuses, a title with no
 * letter or digit, an existing record, a missing body file or a record that cannot be superseded is `refused`; a registry or checkout that
 * cannot be found, a system-state repository with no commit, or a body file that cannot be read
 * is `defective`, a defect's reason ending in `; fix: <remedy>`. Anything else propagates.
 */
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
          rules: found.registry.rules,
          body: input.body,
          bodyFile: input.bodyFile === undefined ? undefined : resolve(cwd, input.bodyFile),
          sections: shape.sections,
          supersedes: input.supersedes,
          status: input.status,
          author,
        });
        return { kind: 'filed', path };
      } catch (caught) {
        if (refusesRecord(caught)) {
          const repair = refusesRecordValues(caught) ? { repair: 'record-values' as const } : {};
          return { kind: 'refused', reason: caught.message, ...repair };
        }
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason };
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
              return defectCall(outcome.reason);
          }
        }),
    }),
  };
  return filing;
}

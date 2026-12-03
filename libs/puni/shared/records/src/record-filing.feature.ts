import { resolve } from 'node:path';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import { defectCall, refuseCall, serviceOf } from '@puni-monorepo/shared-service';
import type { RecordFiling, RecordsCatalog, RecordsRequirements } from './contract';
import {
  BodyFileMissing,
  RecordBodyRefused,
  RecordExists,
  RecordTitleUnsluggable,
  RecordValueRefused,
  refusesRecordValues,
  SupersededRecordRefused,
} from './failures';

/** Whether `caught` is a refusal of what the command line asked to file. */
function isRefusal(caught: unknown): caught is Error {
  return (
    caught instanceof RecordValueRefused ||
    caught instanceof RecordBodyRefused ||
    caught instanceof RecordTitleUnsluggable ||
    caught instanceof RecordExists ||
    caught instanceof BodyFileMissing ||
    caught instanceof SupersededRecordRefused
  );
}

/**
 * The {@link RecordFiling}, the one filing path of every `<group> add` command. From the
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
}: Pick<RecordsRequirements, 'checkoutRegistry' | 'checkoutFiles'> & {
  readonly recordsCatalog: RecordsCatalog;
}): RecordFiling {
  const filing: RecordFiling = {
    file(cwd, shape, input) {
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
        });
        return { kind: 'filed', path };
      } catch (caught) {
        if (isRefusal(caught)) {
          const repair = refusesRecordValues(caught) ? { repair: 'record-values' as const } : {};
          return { kind: 'refused', reason: caught.message, ...repair };
        }
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason };
      }
    },
    service: (leaf) =>
      serviceOf(leaf.request, (root, input) => {
        const outcome = filing.file(root, leaf, input);
        switch (outcome.kind) {
          case 'filed':
            return { path: outcome.path };
          case 'refused':
            return refuseCall(outcome.reason, undefined, outcome.repair);
          case 'defective':
            return defectCall(outcome.reason);
        }
      }),
  };
  return filing;
}

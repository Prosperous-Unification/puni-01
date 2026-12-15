import { scrubbedFields } from '@puni-monorepo/shared-failures';
import type { PuniLeafJournal } from '@puni-monorepo/shared-plan';
import { type } from 'arktype';
import { type PuniBuildFiles, readJson } from './build-files';

const leafEntries = type({
  '[string]': type({ state: "'started'", failures: 'number' })
    .or({ state: "'failed'", failures: 'number', reason: 'string', 'stops?': 'string[]' })
    .or({ state: "'done' | 'pending'", failures: 'number', delivery: 'string' }),
});

/** Each build leaf's fate as one JSON file at `path`; reasons and deliveries scrubbed on write. */
export function createLeafJournal(files: PuniBuildFiles, path: string): PuniLeafJournal {
  const entries = () => readJson(files.readText(path), path, leafEntries, {});
  return {
    read: () => Promise.resolve(new Map(Object.entries(entries()))),
    write: (number, entry) => {
      files.writeText(path, JSON.stringify(scrubbedFields({ ...entries(), [number]: entry })));
      return Promise.resolve();
    },
  };
}

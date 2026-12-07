import type { PuniCheckoutFiles } from '@puni-monorepo/shared-checkout';
import {
  type PuniRecordKind,
  type PuniRecordsCatalog,
  readDataSchemaNames,
  readRecordBody,
} from '@puni-monorepo/shared-records';
import { defectCall } from '@puni-monorepo/shared-service';
import type { PuniFiledVersions } from './contract';

const versionOf = (name: string): number => Number(/\/(\d+)$/u.exec(name)?.[1] ?? Number.NaN);

const byVersion = (left: string, right: string): number =>
  versionOf(left) - versionOf(right) || (left < right ? -1 : left > right ? 1 : 0);

/** Of records of every status. Any unreadable record is a defect, so that no list silently lacks a version. */
export function listFiledVersions(
  recordsCatalog: PuniRecordsCatalog,
  files: PuniCheckoutFiles,
): PuniFiledVersions {
  const byKind = new Map<PuniRecordKind, Set<string>>();
  const unreadable: string[] = [];
  for (const file of recordsCatalog.list(files)) {
    const body = readRecordBody(files.readText(file.path));
    if (body === undefined) {
      unreadable.push(`${file.path} has front matter that cannot be read`);
      continue;
    }
    const read = readDataSchemaNames(body);
    if ('problems' in read) {
      unreadable.push(...read.problems.map((problem) => `${file.path} ${problem}`));
      continue;
    }
    const names = byKind.get(file.kind) ?? new Set<string>();
    for (const name of read.names) names.add(name);
    if (names.size > 0) byKind.set(file.kind, names);
  }
  if (unreadable.length > 0) {
    return defectCall(
      `${unreadable.join('; ')}; fix: correct each record named, in the records repository`,
    );
  }
  return Object.fromEntries(
    [...byKind.keys()]
      .toSorted()
      .map((kind) => [kind, [...(byKind.get(kind) ?? [])].toSorted(byVersion)]),
  );
}

import { posix } from 'node:path';
import type { PuniCheckoutFiles, PuniCheckScope } from '@puni-monorepo/shared-checkout';
import {
  configuredCredential,
  credentialShapes,
  holdsAddress,
  isPrivateAddress,
} from '@puni-monorepo/shared-failures';
import {
  judgePlanDocument,
  judgePlanForm2,
  maskPlanNumbers,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  withoutPlanNumbers,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule } from '../finding';

const configurationExtensions: readonly string[] = [
  '.yml',
  '.yaml',
  '.env',
  '.toml',
  '.json',
  '.ini',
];

function isConfiguration(path: string): boolean {
  const name = posix.basename(path);
  return (
    configurationExtensions.includes(posix.extname(name)) ||
    name === '.env' ||
    name.startsWith('.env.')
  );
}

const pathsEntry = '(paths)';

const byteOrderMark = /^\uFFFD\uFFFD/u;

/**
 * Drops the NULs of UTF-16 text, keeping every ASCII character, the only ones a credential or an
 * address holds; any other line with a NUL is binary: `undefined`.
 */
function decodeLine(line: string): string | undefined {
  if (!line.includes('\0')) return line;
  const body = line.replace(byteOrderMark, '');
  for (const nulParity of [0, 1]) {
    let decoded = '';
    let index = 0;
    for (; index < body.length; index += 1) {
      const isNul = body.charCodeAt(index) === 0;
      if (isNul !== (index % 2 === nulParity)) break;
      if (!isNul) decoded += body.charAt(index);
    }
    if (index === body.length) return decoded;
  }
  return undefined;
}

function listTextLines(
  files: PuniCheckoutFiles,
  scope: PuniCheckScope,
): { readonly path: string; readonly lines: readonly string[] }[] {
  const visible = files.listVisible(scope);
  const texts = visible.map((path) => ({
    path,
    lines: files
      .readText(path)
      .split('\n')
      .map((line) => decodeLine(line) ?? ''),
  }));
  const shown = new Set(visible);
  for (const entry of files.listIndexEntries(scope)) {
    if (entry.kind === 'symlink' && !shown.has(entry.path)) {
      texts.push({ path: entry.path, lines: [entry.target] });
    }
  }
  const paths = texts.map(({ path }) => path);
  return paths.length === 0 ? texts : [...texts, { path: pathsEntry, lines: paths }];
}

export function holdsCredential(line: string): boolean {
  return credentialShapes.some(({ pattern }) => pattern.test(line));
}

/** The finding names the line and the shape, never the text. */
export const forbidPlaintextSecrets: PuniRepositoryRule = {
  id: 'secrets.plaintext',
  since: 1,
  remedy:
    'remove the credential from the file, rotate it, and read it from the environment or a secret store',
  judge({ files, scope }) {
    return listTextLines(files, scope).flatMap(({ path, lines }) => {
      const configuration = isConfiguration(path);
      return lines.flatMap((line, index) => {
        const matched = credentialShapes.filter(({ pattern }) => pattern.test(line));
        if (matched.length === 0 && configuration && configuredCredential.pattern.test(line)) {
          matched.push(configuredCredential);
        }
        return matched.map(({ name }) => ({
          path,
          message: `line ${String(index + 1)} holds what looks like ${name}`,
        }));
      });
    });
  },
};

function forbidAddresses(
  remedy: string,
  admits: (path: string, octets: readonly number[]) => boolean = () => false,
  textOf: (path: string, lines: readonly string[]) => readonly string[] = (_path, lines) => lines,
): PuniRepositoryRule {
  return {
    id: 'secrets.addresses',
    since: 1,
    remedy,
    judge({ files, scope }) {
      return listTextLines(files, scope).flatMap(({ path, lines }) =>
        textOf(path, lines).flatMap((line, index): PuniRuleBreach[] =>
          holdsAddress(line, (octets) => admits(path, octets))
            ? [{ path, message: `line ${String(index + 1)} holds an IPv4 address` }]
            : [],
        ),
      );
    },
  };
}

export const forbidStateAddresses = forbidAddresses(
  "move the address to the operator's SSH configuration or the records repository and name the host by its SSH alias; a test uses 192.0.2.0/24",
);

export const recordsOperationsDirectory = 'dash/';

/** Work item numbers of four parts look like addresses. */
function withoutWorkItems(path: string, lines: readonly string[]): readonly string[] {
  if (!path.startsWith('nav/plans/') || !lines.some((line) => holdsAddress(line))) return lines;
  const body = readRecordBody(lines.join('\n'));
  const held = body === undefined ? undefined : readRecordData('plan', body, recordDataSchemas);
  const found = held?.kind === 'document' ? held.document : undefined;
  const judged = [judgePlanDocument(found), judgePlanForm2(found)].find(
    (read) => 'document' in read,
  );
  if (judged === undefined || !('document' in judged)) return lines;
  const { document } = judged;
  if (holdsAddress(JSON.stringify(withoutPlanNumbers(document)))) return lines;
  return maskPlanNumbers(lines, document);
}

/** Private-range addresses are allowed under `dash/`, beside the inventory that names those servers. */
export const forbidRecordsAddresses = forbidAddresses(
  "move a public address to the operator's SSH configuration and name the host by its SSH alias; a private-range address may stay only in a file under dash/",
  (path, octets) => path.startsWith(recordsOperationsDirectory) && isPrivateAddress(octets),
  withoutWorkItems,
);

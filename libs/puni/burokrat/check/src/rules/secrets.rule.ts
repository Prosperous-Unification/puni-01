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

/** The extensions of the configuration files `configuredCredential` is judged in. */
const configurationExtensions: readonly string[] = [
  '.yml',
  '.yaml',
  '.env',
  '.toml',
  '.json',
  '.ini',
];

/** Whether the file at `path` is configuration: one of those extensions, or a `.env.<name>`. */
function isConfiguration(path: string): boolean {
  const name = posix.basename(path);
  return (
    configurationExtensions.includes(posix.extname(name)) ||
    name === '.env' ||
    name.startsWith('.env.')
  );
}

/** The entry whose lines are the paths of the visible files a scope owns, one per line. */
const pathsEntry = '(paths)';

/** A byte order mark read as UTF-8: two replacement characters. */
const byteOrderMark = /^\uFFFD\uFFFD/u;

/**
 * `line` as text to judge. A line without NUL is itself. A line of UTF-16 text, a NUL at every
 * other place (after the byte order mark a first line starts with), as UTF-8 reads it, is decoded
 * by dropping the NULs; that keeps every ASCII character, the only ones a credential shape or an
 * address holds. Any other line holding a NUL is binary: `undefined`.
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

/**
 * Each visible file the scope owns, as its path and lines, each line decoded by `decodeLine`
 * and a binary one left empty; each symlink of the git index the scope owns that no visible
 * file stands for, as its path and its target text, the one line git holds for it; then
 * {@link pathsEntry}, whose lines are all those paths, so that a file name is judged as its text
 * is without a finding printing it.
 */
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

/** Whether `line` holds text shaped like a credential, by `credentialShapes`. */
export function holdsCredential(line: string): boolean {
  return credentialShapes.some(({ pattern }) => pattern.test(line));
}

/**
 * No visible file or symlink target the scope owns, read as `listTextLines` reads them, nor a
 * path of one, holds text shaped like a credential, by
 * `credentialShapes` of `@puni-monorepo/shared-failures`, nor a configuration file (`.yml`, `.yaml`,
 * `.env`, `.toml`, `.json`, `.ini`, `.env.<name>`) a credential assigned a bare value, by
 * `configuredCredential`. The finding names the line and the shape, never the text.
 */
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

/**
 * No visible file or symlink target the scope owns, read as `listTextLines` reads them, nor a
 * path of one, holds an IPv4 address literal, except loopback (`127.0.0.0/8`), `0.0.0.0`, `255.255.255.255` and the
 * documentation ranges `192.0.2.0/24`, `198.51.100.0/24` and `203.0.113.0/24`, and except what
 * `admits` passes for the file's path, its lines judged as `textOf` gives them. The finding names the line, never the address. `remedy`
 * says where the address belongs instead.
 */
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

/** No address in a system-state repository, by `forbidAddresses`. */
export const forbidStateAddresses = forbidAddresses(
  "move the address to the operator's SSH configuration or the records repository and name the host by its SSH alias; a test uses 192.0.2.0/24",
);

/** The directory of a records repository that holds what running operations needs now. */
export const recordsOperationsDirectory = 'dash/';

/**
 * The `lines` of the file at `path`, those of a plan without its own work items' numbers where it
 * lists them, which look like addresses when they have four parts. A plan that holds an address anywhere else keeps them all.
 */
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

/**
 * No address in a records repository, by `forbidAddresses`, but a private-range one
 * ({@link isPrivateAddress}) in a file under {@link recordsOperationsDirectory}: the servers'
 * private facts live there, beside the inventory that names them. A public address belongs in
 * the operator's SSH configuration only; `nav/` and `bur/` hold none, and no file name holds one.
 */
export const forbidRecordsAddresses = forbidAddresses(
  "move a public address to the operator's SSH configuration and name the host by its SSH alias; a private-range address may stay only in a file under dash/",
  (path, octets) => path.startsWith(recordsOperationsDirectory) && isPrivateAddress(octets),
  withoutWorkItems,
);

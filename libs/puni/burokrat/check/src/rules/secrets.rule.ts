import { posix } from 'node:path';
import type { CheckoutFiles, CheckScope } from '@puni-monorepo/shared-checkout';
import { configuredCredential, credentialShapes } from '@puni-monorepo/shared-failures';
import type { Breach, Rule } from '../finding';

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
  files: CheckoutFiles,
  scope: CheckScope,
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
export const forbidPlaintextSecrets: Rule = {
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

/** The documentation ranges of RFC 5737, as the first three numbers of their addresses. */
const documentationRanges: readonly string[] = ['192.0.2', '198.51.100', '203.0.113'];

/** Whether an address may be written down: loopback, `0.0.0.0`, broadcast or documentation. */
function isAllowedAddress(octets: readonly number[]): boolean {
  const address = octets.join('.');
  return (
    octets[0] === 127 ||
    address === '0.0.0.0' ||
    address === '255.255.255.255' ||
    documentationRanges.includes(octets.slice(0, 3).join('.'))
  );
}

/** Four dotted numbers, not inside a longer dotted run or a word. */
const dottedQuad = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\w|\.\d)/gu;

/**
 * Whether an address is in a private range: `10/8`, `172.16/12`, `192.168/16`, or
 * `100.64/10`, the shared range a tailnet gives its devices.
 */
export function isPrivateAddress(octets: readonly number[]): boolean {
  const [first = -1, second = -1] = octets;
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127)
  );
}

/**
 * Whether `line` holds an IPv4 address literal that may not be written down, `admitted` naming
 * the further addresses that may.
 */
function holdsAddressBeyond(
  line: string,
  admitted: (octets: readonly number[]) => boolean,
): boolean {
  return [...line.matchAll(dottedQuad)].some((match) => {
    const octets = match.slice(1, 5).map(Number);
    return octets.every((octet) => octet <= 255) && !isAllowedAddress(octets) && !admitted(octets);
  });
}

/** Whether `line` holds an IPv4 address literal that may not be written down. */
export function holdsAddress(line: string): boolean {
  return holdsAddressBeyond(line, () => false);
}

/**
 * No visible file or symlink target the scope owns, read as `listTextLines` reads them, nor a
 * path of one, holds an IPv4 address literal, except loopback (`127.0.0.0/8`), `0.0.0.0`, `255.255.255.255` and the
 * documentation ranges `192.0.2.0/24`, `198.51.100.0/24` and `203.0.113.0/24`, and except what
 * `admits` passes for the file's path. The finding names the line, never the address. `remedy`
 * says where the address belongs instead.
 */
function forbidAddresses(
  remedy: string,
  admits: (path: string, octets: readonly number[]) => boolean = () => false,
): Rule {
  return {
    id: 'secrets.addresses',
    since: 1,
    remedy,
    judge({ files, scope }) {
      return listTextLines(files, scope).flatMap(({ path, lines }) =>
        lines.flatMap((line, index): Breach[] =>
          holdsAddressBeyond(line, (octets) => admits(path, octets))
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
 * No address in a records repository, by `forbidAddresses`, but a private-range one
 * ({@link isPrivateAddress}) in a file under {@link recordsOperationsDirectory}: the servers'
 * private facts live there, beside the inventory that names them. A public address belongs in
 * the operator's SSH configuration only; `nav/` and `bur/` hold none, and no file name holds one.
 */
export const forbidRecordsAddresses = forbidAddresses(
  "move a public address to the operator's SSH configuration and name the host by its SSH alias; a private-range address may stay only in a file under dash/",
  (path, octets) => path.startsWith(recordsOperationsDirectory) && isPrivateAddress(octets),
);

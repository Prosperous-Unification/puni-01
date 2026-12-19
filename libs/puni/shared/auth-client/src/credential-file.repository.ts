import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { type } from 'arktype';
import { isMissingPath } from '@puni-monorepo/shared-failures';
import type { PuniAgentCredential, PuniCredentialFiles } from './contract';
import { PuniCredentialFileUnreadable } from './failures';

// '+': 'reject', so that a file with more than these two is refused, not read past.
const credential = type('string.json.parse').to({
  '+': 'reject',
  token: 'string > 0',
  key: 'string > 0',
});

async function writeCredential(path: string, written: PuniAgentCredential): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.${String(process.pid)}.partial`;
  const { token, key } = written;
  await writeFile(partial, `${JSON.stringify({ token, key })}\n`, { mode: 0o600 });
  await rename(partial, path);
}

async function credentialAt(path: string): Promise<PuniAgentCredential | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (cause) {
    if (isMissingPath(cause)) return undefined;
    throw cause;
  }
  const read = credential(text);
  if (read instanceof type.errors) {
    throw new PuniCredentialFileUnreadable({ details: { path, problem: read.summary } });
  }
  return read;
}

/**
 * Under XDG_CONFIG_HOME where it is set to an absolute path, as the XDG base directory
 * specification has it: a relative one is ignored.
 */
function defaultDirectory(): string {
  const named = process.env['XDG_CONFIG_HOME'];
  const configHome = named === undefined || !isAbsolute(named) ? join(homedir(), '.config') : named;
  return join(configHome, 'puni', 'auth');
}

export function createCredentialFiles(): PuniCredentialFiles {
  return { defaultDirectory, writeCredential, credentialAt };
}

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type } from 'arktype';
import { calculateJwkThumbprint } from 'jose';
import { errnoOf, isMissingPath } from '@puni-monorepo/shared-failures';
import type { PuniKeyFile, PuniKeyFiles } from './contract';
import { PuniKeyFileExposed, PuniKeyFileMissing, PuniKeyFileUnreadable } from './failures';
import type { PuniKeyHandle } from './key-handle';

const ecdsa = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const base64url = /^[\w-]+$/u;
const privateJwk = type('string.json.parse').to({
  kty: "'EC'",
  crv: "'P-256'",
  x: base64url,
  y: base64url,
  d: base64url,
});
const ownerOnly = 0o600;
const othersBits = 0o077;
/** A new key is exported once, to be written; the key read back never is. */
const isExportedToWrite = true;
const isExportableOnceRead = false;

/** Writes a new key; where another process wrote one first, keeps theirs. */
async function makeKeyFile(path: string): Promise<void> {
  const pair = await crypto.subtle.generateKey(ecdsa, isExportedToWrite, ['sign']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, `${JSON.stringify({ kty, crv, x, y, d })}\n`, {
      mode: ownerOnly,
      flag: 'wx',
    });
  } catch (cause) {
    if (errnoOf(cause) !== 'EEXIST') throw cause;
  }
}

async function readOrMakeKeyText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (cause) {
    if (!isMissingPath(cause)) throw cause;
    await makeKeyFile(path);
    return readFile(path, 'utf8');
  }
}

async function readExistingKeyText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (cause) {
    if (isMissingPath(cause)) throw new PuniKeyFileMissing({ details: { path }, cause });
    throw cause;
  }
}

/** The key's private half is imported once, not extractable, and read by no method. */
async function keyIn(path: string, text: string): Promise<PuniKeyFile> {
  const { mode } = await stat(path);
  if ((mode & othersBits) !== 0) {
    throw new PuniKeyFileExposed({ details: { path, mode: (mode & 0o777).toString(8) } });
  }
  const jwk = privateJwk(text);
  if (jwk instanceof type.errors) {
    throw new PuniKeyFileUnreadable({ details: { path, problem: jwk.summary } });
  }
  const privateKey = await crypto.subtle.importKey('jwk', jwk, ecdsa, isExportableOnceRead, [
    'sign',
  ]);
  const publicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as const;
  const thumbprint = await calculateJwkThumbprint(publicJwk);
  const signer: PuniKeyHandle = {
    alg: 'ES256',
    // WebCrypto's ECDSA signature is r and s side by side, the form JWS writes.
    sign: async (bytes) =>
      new Uint8Array(
        await crypto.subtle.sign({ ...ecdsa, hash: 'SHA-256' }, privateKey, new Uint8Array(bytes)),
      ),
    thumbprint: () => Promise.resolve(thumbprint),
    publicJwk: () => Promise.resolve(publicJwk),
  };
  return { signer, reference: path };
}

export function createKeyFiles(): PuniKeyFiles {
  return {
    openKey: async (path) => keyIn(path, await readOrMakeKeyText(path)),
    openExistingKey: async (path) => keyIn(path, await readExistingKeyText(path)),
  };
}

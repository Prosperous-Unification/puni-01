import type { PuniClock, PuniSecretStore } from '@puni-monorepo/user-platform-ports';
import type { PuniSecretSettings } from './contract';
import { formatEnvelope, type PuniSecretEnvelopes, readEnvelope } from './envelope';
import { PuniColumnKeyRefused, PuniEnvelopeRefused } from './failures';
import { createLeasedSecretReader } from './leased-secrets';

const algorithm = 'AES-GCM';
const nonceBytes = 12;
const isExtractable = false;

function importKey(bytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bytes, algorithm, isExtractable, ['encrypt', 'decrypt']);
}

/** The nonce, then the ciphertext with its tag, in base64; `context` must be the same to decrypt. */
async function encrypt(
  key: CryptoKey,
  plain: Uint8Array<ArrayBuffer>,
  context: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(nonceBytes));
  const additionalData = new TextEncoder().encode(context);
  const encrypted = await crypto.subtle.encrypt(
    { name: algorithm, iv, additionalData },
    key,
    plain,
  );
  return Buffer.concat([iv, new Uint8Array(encrypted)]).toString('base64');
}

async function decrypt(
  key: CryptoKey,
  encrypted: string,
  context: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = Uint8Array.from(Buffer.from(encrypted, 'base64'));
  const iv = bytes.subarray(0, nonceBytes);
  const additionalData = new TextEncoder().encode(context);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: algorithm, iv, additionalData },
      key,
      bytes.subarray(nonceBytes),
    ),
  );
}

export function createSecretEnvelopes({
  secretStore,
  clock,
  secretSettings: { columnKeyPath },
}: {
  readonly secretStore: Pick<PuniSecretStore, 'get'>;
  readonly clock: PuniClock;
  readonly secretSettings: Pick<PuniSecretSettings, 'columnKeyPath'>;
}): PuniSecretEnvelopes {
  const readSecret = createLeasedSecretReader({ secretStore, clock });
  const readColumnKey = async (reference: { readonly path: string; readonly version?: number }) => {
    const { path } = reference;
    const { value, version } = await readSecret(reference);
    if (!/^[\w+/-]{43}=?$/u.test(value)) {
      throw new PuniColumnKeyRefused({ details: { path, version } });
    }
    const key = await importKey(Uint8Array.from(Buffer.from(value, 'base64')));
    return { key, version, context: `${path}@${String(version)}` };
  };
  return {
    async seal(plain, column) {
      const wrapping = await readColumnKey({ path: columnKeyPath });
      const ownKey = crypto.getRandomValues(new Uint8Array(32));
      return formatEnvelope({
        ciphertext: await encrypt(await importKey(ownKey), new TextEncoder().encode(plain), column),
        wrappedKey: await encrypt(wrapping.key, ownKey, wrapping.context),
        keyRef: columnKeyPath,
        keyVersion: wrapping.version,
      });
    },
    async open(stored, column) {
      const envelope = readEnvelope(stored);
      if (envelope === undefined) {
        throw new PuniEnvelopeRefused({ details: { column, problem: 'it is no envelope' } });
      }
      const { ciphertext, wrappedKey, keyRef, keyVersion } = envelope;
      const wrapping = await readColumnKey({ path: keyRef, version: keyVersion });
      try {
        const ownKey = await importKey(await decrypt(wrapping.key, wrappedKey, wrapping.context));
        return new TextDecoder().decode(await decrypt(ownKey, ciphertext, column));
      } catch (caught) {
        const problem = `it was not encrypted for this column by version ${String(keyVersion)} of the key ${keyRef}, or was changed since`;
        throw new PuniEnvelopeRefused({ details: { column, problem }, cause: caught });
      }
    },
  };
}

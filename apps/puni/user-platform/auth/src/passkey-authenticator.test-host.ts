import { createHash, randomBytes } from 'node:crypto';

type Cbor = number | string | Uint8Array | readonly Cbor[] | ReadonlyMap<number | string, Cbor>;

function isCborMap(given: Cbor): given is ReadonlyMap<number | string, Cbor> {
  return given instanceof Map;
}

/** The head of a CBOR item of `major` type with the argument `value`. */
function cborHead(major: number, value: number): Uint8Array {
  const type = major << 5;
  if (value < 24) return Uint8Array.of(type | value);
  if (value < 0x1_00) return Uint8Array.of(type | 24, value);
  if (value < 0x1_00_00) return Uint8Array.of(type | 25, value >> 8, value & 0xff);
  const head = new Uint8Array(5);
  head[0] = type | 26;
  new DataView(head.buffer).setUint32(1, value);
  return head;
}

/** As much CBOR as WebAuthn's answers need: integers, text, bytes, arrays and maps. */
function encodeCbor(given: Cbor): Uint8Array {
  if (typeof given === 'number') return given >= 0 ? cborHead(0, given) : cborHead(1, -1 - given);
  if (typeof given === 'string') {
    const text = new TextEncoder().encode(given);
    return Buffer.concat([cborHead(3, text.length), text]);
  }
  if (given instanceof Uint8Array) return Buffer.concat([cborHead(2, given.length), given]);
  if (isCborMap(given)) {
    const entries = [...given.entries()].flatMap(([key, entry]) => [
      encodeCbor(key),
      encodeCbor(entry),
    ]);
    return Buffer.concat([cborHead(5, given.size), ...entries]);
  }
  return Buffer.concat([cborHead(4, given.length), ...given.map(encodeCbor)]);
}

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest();

/** WebCrypto signs ECDSA as r and s side by side; WebAuthn wants them in DER. */
function derOf(signature: Uint8Array): Uint8Array {
  const integer = (half: Uint8Array) => {
    let start = 0;
    while (start < half.length - 1 && half[start] === 0) start += 1;
    const trimmed = half.subarray(start);
    const padded = (trimmed[0] ?? 0) & 0x80 ? Buffer.concat([Uint8Array.of(0), trimmed]) : trimmed;
    return Buffer.concat([Uint8Array.of(0x02, padded.length), padded]);
  };
  const body = Buffer.concat([integer(signature.subarray(0, 32)), integer(signature.subarray(32))]);
  return Buffer.concat([Uint8Array.of(0x30, body.length), body]);
}

const counterBytes = (count: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, count);
  return bytes;
};

/** User present, user verified, and, at registration, a credential attached. */
const flags = { registration: 0x45, authentication: 0x05 };

interface PuniAuthenticatorOptions {
  readonly challenge: string;
}

/**
 * A platform authenticator in software, with one ES256 key over the runtime's WebCrypto, answering
 * for `origin` as a browser there would. Its answers are those WebAuthn gives a page as JSON.
 */
export async function createTestAuthenticator({ origin }: { readonly origin: string }) {
  const rpIdHash = sha256(new URL(origin).hostname);
  const credentialId = randomBytes(16);
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const coseKey = new Map<number, Cbor>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, publicKey.subarray(1, 33)],
    [-3, publicKey.subarray(33, 65)],
  ]);
  let signCount = 0;
  const clientDataOf = (type: string, { challenge }: PuniAuthenticatorOptions) =>
    new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const id = base64url(credentialId);
  return {
    id,
    /** The answer to `navigator.credentials.create` with the registration options of `options`. */
    register: (options: PuniAuthenticatorOptions) => {
      const credentialLength = Uint8Array.of(credentialId.length >> 8, credentialId.length & 0xff);
      const authData = Buffer.concat([
        rpIdHash,
        Uint8Array.of(flags.registration),
        counterBytes(0),
        new Uint8Array(16),
        credentialLength,
        credentialId,
        encodeCbor(coseKey),
      ]);
      const attestationObject = encodeCbor(
        new Map<string, Cbor>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      );
      return {
        id,
        rawId: id,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: base64url(clientDataOf('webauthn.create', options)),
          attestationObject: base64url(attestationObject),
          transports: ['internal'],
        },
      };
    },
    /** The answer to `navigator.credentials.get` with the authentication options of `options`. */
    authenticate: async (options: PuniAuthenticatorOptions) => {
      signCount += 1;
      const authenticatorData = Buffer.concat([
        rpIdHash,
        Uint8Array.of(flags.authentication),
        counterBytes(signCount),
      ]);
      const clientData = clientDataOf('webauthn.get', options);
      const signed = Buffer.concat([authenticatorData, sha256(clientData)]);
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        keys.privateKey,
        signed,
      );
      return {
        id,
        rawId: id,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: base64url(clientData),
          authenticatorData: base64url(authenticatorData),
          signature: base64url(derOf(new Uint8Array(signature))),
        },
      };
    },
  };
}

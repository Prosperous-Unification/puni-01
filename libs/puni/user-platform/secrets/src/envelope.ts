import { type } from 'arktype';

const secretEnvelope = type('string.json.parse').to({
  /** Encrypted by a key of its own, which `wrappedKey` is, encrypted by the key `keyRef` names. */
  ciphertext: 'string',
  wrappedKey: 'string',
  /** A path in the SecretStore. */
  keyRef: 'string',
  keyVersion: 'number.integer >= 1',
});

type SecretEnvelope = typeof secretEnvelope.infer;

export function formatEnvelope(envelope: SecretEnvelope): string {
  return JSON.stringify(envelope);
}

/** Undefined where `stored` is no envelope, without the problems, which would repeat the value. */
export function readEnvelope(stored: unknown): SecretEnvelope | undefined {
  const envelope = secretEnvelope(stored);
  return envelope instanceof type.errors ? undefined : envelope;
}

/** `column` is `table.column`; an envelope opens only for the column it was sealed for. */
export interface PuniSecretEnvelopes {
  seal(plain: string, column: string): Promise<string>;
  open(stored: unknown, column: string): Promise<string>;
}

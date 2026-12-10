export { readRulesSection } from '@puni-monorepo/shared-checkout';

/**
 * Only the owner adds a digest, after changing the rules: under the next rules version, with the digest
 * `agents.rules` prints.
 */
export const agentsRulesDigests: Readonly<Record<number, string>> = {
  1: '3770cefd54ff429b',
  12: 'c70c1cd8991a5682',
  13: '48aa91bce3b78981',
  17: '2c2e72706a539182',
};

export function rulesDigestAt(
  digests: Readonly<Record<number, string>>,
  pin: number,
): string | undefined {
  const rulesVersions = Object.keys(digests)
    .map(Number)
    .filter((rulesVersion) => rulesVersion <= pin);
  return rulesVersions.length === 0 ? undefined : digests[Math.max(...rulesVersions)];
}

const fnvOffset = 0xcbf29ce484222325n;
const fnvPrime = 0x100000001b3n;
const sixtyFourBits = (1n << 64n) - 1n;

/**
 * FNV-1a 64-bit as 16 hex digits, whitespace runs collapsed so rewrapping keeps it. It detects
 * edits, not attackers: a colliding text is easy to craft.
 */
export function digestRulesSection(section: string): string {
  const normalised = section.replace(/\s+/gu, ' ').trim();
  let hash = fnvOffset;
  for (const byte of new TextEncoder().encode(normalised)) {
    hash = ((hash ^ BigInt(byte)) * fnvPrime) & sixtyFourBits;
  }
  return hash.toString(16).padStart(16, '0');
}

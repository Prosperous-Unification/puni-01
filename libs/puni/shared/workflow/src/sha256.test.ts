import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { sha256, sha256OfBytes } from './sha256';

describe('[p20] sha256', () => {
  test.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ])('%j has the FIPS 180-4 digest', (text, digest) => {
    expect(sha256(text)).toBe(digest);
  });

  test('matches the runtime on every padding edge, several blocks and non-ASCII text', () => {
    const texts = [55, 56, 63, 64, 65, 119, 120, 1000].map((length) => 'x'.repeat(length));
    for (const text of [...texts, 'Grüße, 世界 🌍', 'a\nb\r\n']) {
      expect(sha256(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });

  test('of bytes that are no UTF-8 text matches the runtime', () => {
    const bytes = Uint8Array.from({ length: 300 }, (_, at) => (at * 37 + 255) % 256);
    expect(sha256OfBytes(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
  });
});

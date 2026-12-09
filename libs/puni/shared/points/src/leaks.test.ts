import { expect, test } from 'bun:test';
import { leakIn } from './index';

const token = ['ghp', '0'.repeat(36)].join('_');
const address = ['10', '1', '2', '3'].join('.');

test.each([
  ['a path under any root', 'in /srv/b/x.ts', 'host-path'],
  ['a credential', `use ${token}`, 'credential'],
  ['a credential across lines', '-----BEGIN PRIVATE\nKEY-----', 'credential'],
  ['an address', `at ${address}`, 'address'],
  ['a loopback address', 'at 127.0.0.1', undefined],
  ['anything else', 'in src/x.ts', undefined],
])('[p10] [smoke] finds %s in a value, and quotes no secret', (_name, text, code) => {
  for (const value of [{ a: [{ b: text }] }, { [text]: 1 }]) {
    const leak = leakIn(value, ['/srv/a', '/srv/b']);
    expect(leak?.code).toBe(code as 'address');
    expect(leak?.problem ?? '').not.toMatch(new RegExp(`${token}|${address}`, 'u'));
  }
});

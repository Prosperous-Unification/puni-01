import { describe, expect, test } from 'bun:test';
import { withoutAddresses } from './verify.command';

// Built at run time: a committed file holds documentation addresses alone.
const privateV4 = ['10', '9', '8', '7'].join('.');
const publicV6 = ['2a01', '4f8', 'c0c', '1::5'].join(':');

describe('[p10] what verify prints', () => {
  test('holds no address a real node could have, as written or escaped in a pattern', () => {
    expect(withoutAddresses(`tcp ${privateV4}:4317 (otelcol-contrib)`)).toBe(
      'tcp <address>:4317 (otelcol-contrib)',
    );
    expect(withoutAddresses(`permitopen="${privateV4.replaceAll('.', '\\.')}:22"`)).toBe(
      'permitopen="<address>:22"',
    );
    expect(withoutAddresses(`from [${publicV6}]:22`)).toBe('from [<address>]:22');
  });

  test('keeps loopback, any and documentation addresses, escaped or not', () => {
    for (const kept of [
      '127.0.0.1',
      '0.0.0.0',
      '192.0.2.15',
      '198\\.51\\.100\\.2',
      '::1',
      '2001:db8::5',
    ]) {
      expect(withoutAddresses(`at ${kept} now`)).toBe(`at ${kept} now`);
    }
  });
});

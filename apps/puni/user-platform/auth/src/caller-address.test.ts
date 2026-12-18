import { describe, expect, test } from 'bun:test';

const feServer = '192.0.2.5';

/** The IP auth keys a request by, whose X-Forwarded-For was `given`, come from `connection`. */
async function readIp(
  given: string | undefined,
  connection: string | undefined,
  trustedProxies: readonly string[],
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { clientIpOf, judgedHeadersOf } = await import('./caller-address');
  const headers = new Headers(given === undefined ? {} : { 'x-forwarded-for': given });
  return clientIpOf(judgedHeadersOf(headers, connection, trustedProxies), trustedProxies);
}

describe('[p10] the client IP auth keys a request by', () => {
  test('behind the fe’s server, is the address that server called from, whatever the client wrote', async () => {
    expect(await readIp('192.0.2.1', feServer, [feServer])).toBe('192.0.2.1');
    expect(await readIp('192.0.2.9, 192.0.2.1', feServer, [feServer])).toBe('192.0.2.1');
    expect(await readIp(`192.0.2.9, ${feServer}, 192.0.2.1`, feServer, [feServer])).toBe(
      '192.0.2.1',
    );
  });

  test('straight to auth, is the address of the connection, whatever the client wrote', async () => {
    const direct = '192.0.2.7';
    for (const given of [undefined, '192.0.2.9', `192.0.2.9, ${feServer}`, feServer]) {
      expect(await readIp(given, direct, [feServer])).toBe(direct);
      expect(await readIp(given, direct, [])).toBe(direct);
    }
  });

  test('of IPv6, is its /64, so that addresses in one /64 are one client and those of another are not', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { clientIpv6Prefix, ipAddressOptionsOf } = await import('./caller-address');
    expect(clientIpv6Prefix).toBe(64);
    expect(ipAddressOptionsOf([feServer]).ipv6Subnet).toBe(clientIpv6Prefix);
    const one = await readIp('2001:db8:1:2::1', feServer, [feServer]);
    expect(await readIp('2001:db8:1:2:ffff:ffff:ffff:ffff', feServer, [feServer])).toBe(one);
    expect(await readIp('2001:db8:1:3::1', feServer, [feServer])).not.toBe(one);
    expect(await readIp('192.0.2.2', feServer, [feServer])).not.toBe(
      await readIp('192.0.2.1', feServer, [feServer]),
    );
  });

  test('answered in process, is read from the header as it came', async () => {
    expect(await readIp('192.0.2.3', undefined, [])).toBe('192.0.2.3');
  });
});

describe('[p20] a trusted proxy', () => {
  test.each([
    ['192.0.2.5', true],
    ['192.0.2.0/24', true],
    ['2001:db8::1', true],
    ['2001:db8::/64', true],
    ['192.0.2.0/33', false],
    ['2001:db8::/129', false],
    ['192.0.2.0/24/8', false],
    ['192.0.2.0/', false],
    ['fe.example', false],
    ['', false],
  ])('%s is an address or a range: %p', async (entry, isAccepted) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isAddressOrRange } = await import('./caller-address');
    expect(isAddressOrRange(entry)).toBe(isAccepted);
  });
});

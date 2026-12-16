import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { Resolver } from 'node:dns/promises';
import { once } from 'node:events';
import { DiBag } from 'di-bag';

const recordTypes = { A: 1, TXT: 16, AAAA: 28 } as const;
const responseCodes = { answered: 0, serverFailure: 2, noSuchName: 3 } as const;

interface ServedRecord {
  readonly type: keyof typeof recordTypes;
  readonly content: Buffer;
}

/** A TXT record of `parts`, each of at most 255 bytes. */
function txtRecord(...parts: readonly string[]): ServedRecord {
  const strings = parts.map((part) =>
    Buffer.concat([Buffer.from([part.length]), Buffer.from(part)]),
  );
  return { type: 'TXT', content: Buffer.concat(strings) };
}

const longText = `${'a'.repeat(255)}${'b'.repeat(45)}`;

/** What the name server of these tests holds; a name that is absent does not exist. */
const servedNames = new Map<string, readonly ServedRecord[] | 'failing'>([
  [
    'both.example.test',
    [
      { type: 'A', content: Buffer.from([192, 0, 2, 1]) },
      { type: 'AAAA', content: Buffer.from('20010db8000000000000000000000001', 'hex') },
    ],
  ],
  ['ipv4-only.example.test', [{ type: 'A', content: Buffer.from([192, 0, 2, 2]) }]],
  ['claimed.example.test', [txtRecord('puni-verification=one'), txtRecord('v=spf1 -all')]],
  [
    'long.example.test',
    [txtRecord(longText.slice(0, 255), longText.slice(255)), txtRecord('next')],
  ],
  ['failing.example.test', 'failing'],
]);

/** The answer to `query`, a DNS message with one question. */
function answerQuery(query: Buffer): Buffer {
  const labels: string[] = [];
  let offset = 12;
  for (let length = query.readUInt8(offset); length > 0; length = query.readUInt8(offset)) {
    labels.push(query.toString('latin1', offset + 1, offset + 1 + length));
    offset += length + 1;
  }
  const type = query.readUInt16BE(offset + 1);
  const served = servedNames.get(labels.join('.'));
  const records =
    served === undefined || served === 'failing'
      ? []
      : served.filter((record) => recordTypes[record.type] === type);
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  const code =
    served === undefined ? 'noSuchName' : served === 'failing' ? 'serverFailure' : 'answered';
  header.writeUInt16BE(0x8180 | responseCodes[code], 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(records.length, 6);
  const answers = records.map(({ content }) => {
    const answer = Buffer.alloc(12);
    answer.writeUInt16BE(0xc00c, 0);
    answer.writeUInt16BE(type, 2);
    answer.writeUInt16BE(1, 4);
    answer.writeUInt32BE(60, 6);
    answer.writeUInt16BE(content.length, 10);
    return Buffer.concat([answer, content]);
  });
  return Buffer.concat([header, query.subarray(12, offset + 5), ...answers]);
}

const queries = new Resolver();
const nameServer = createSocket('udp4');

beforeAll(async () => {
  nameServer.on('message', (query, { port, address }) => {
    nameServer.send(answerQuery(query), port, address);
  });
  nameServer.bind(0, '127.0.0.1');
  await once(nameServer, 'listening');
  queries.setServers([`127.0.0.1:${String(nameServer.address().port)}`]);
});

afterAll(() => {
  nameServer.close();
});

async function createResolver() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSystemDnsResolver } = await import('./index');
  return createSystemDnsResolver(queries);
}

describe('[p20] the system resolver', () => {
  test('finds the IPv4 and the IPv6 addresses of a host', async () => {
    const resolver = await createResolver();
    expect(await resolver.resolve('both.example.test')).toEqual({
      outcome: 'found',
      records: ['192.0.2.1', '2001:db8::1'],
    });
  });

  test('finds a host that has addresses of one kind only', async () => {
    const resolver = await createResolver();
    expect(await resolver.resolve('ipv4-only.example.test')).toEqual({
      outcome: 'found',
      records: ['192.0.2.2'],
    });
  });

  test('gives each TXT record as one string, the parts of a long one joined', async () => {
    const resolver = await createResolver();
    expect(await resolver.txt('claimed.example.test')).toEqual({
      outcome: 'found',
      records: ['puni-verification=one', 'v=spf1 -all'],
    });
    expect(await resolver.txt('long.example.test')).toEqual({
      outcome: 'found',
      records: [longText, 'next'],
    });
  });

  test.each(['absent.example.test', 'claimed.example.test'])(
    'says that a host without addresses is missing: %s',
    async (host) => {
      const resolver = await createResolver();
      expect(await resolver.resolve(host)).toEqual({ outcome: 'missing' });
    },
  );

  test.each(['absent.example.test', 'both.example.test'])(
    'says that a name without TXT records is missing: %s',
    async (name) => {
      const resolver = await createResolver();
      expect(await resolver.txt(name)).toEqual({ outcome: 'missing' });
    },
  );

  test('rejects when the lookup fails, so a failure never reads as a missing name', async () => {
    const resolver = await createResolver();
    const serverFailure = { code: 'ESERVFAIL' };
    await assert.rejects(resolver.txt('failing.example.test'), serverFailure);
    await assert.rejects(resolver.resolve('failing.example.test'), serverFailure);
  });

  test('is what the module resolves, asking as this host is set up to', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { userPlatformDnsModule } = await import('./index');
    const container = DiBag.createBuilder()
      .withInstalledModules([userPlatformDnsModule])
      .buildContainer();
    onTestFinished(() => container.close());
    const answer = await container.resolve('dnsResolver').resolve('localhost');
    assert.ok(answer.outcome === 'found');
    expect(answer.records).toContain('127.0.0.1');
  });
});

describe('[p20] the test resolver', () => {
  test('answers from its records, which a test may change', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createTestDnsResolver } = await import('./index');
    const txt = new Map([['example.test', ['puni-verification=one']]]);
    const addresses = new Map([['example.test', ['192.0.2.1']]]);
    const resolver = createTestDnsResolver({ txt, addresses });
    expect(await resolver.txt('example.test')).toEqual({
      outcome: 'found',
      records: ['puni-verification=one'],
    });
    expect(await resolver.resolve('example.test')).toEqual({
      outcome: 'found',
      records: ['192.0.2.1'],
    });
    txt.delete('example.test');
    expect(await resolver.txt('example.test')).toEqual({ outcome: 'missing' });
  });

  test('says that a name it has no record of is missing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createTestDnsResolver } = await import('./index');
    const resolver = createTestDnsResolver({ addresses: new Map([['empty.test', []]]) });
    expect(await resolver.txt('absent.test')).toEqual({ outcome: 'missing' });
    expect(await resolver.resolve('absent.test')).toEqual({ outcome: 'missing' });
    expect(await resolver.resolve('empty.test')).toEqual({ outcome: 'missing' });
  });
});

// Hosted qualification range fixture.

import { describe, expect, test } from 'bun:test';
import {
  aloneBecause,
  breakBatches,
  largestBatch,
  quickBreaks,
  rolesOfCases,
  targetsOf,
} from './infra-test-breaks';
import { nodeTypes } from './nodes';
import type { PuniCaseFile, PuniProbe, PuniVerifyCase } from './verify-cases';

const caseOf = (
  id: string,
  broken: string,
  probe: PuniProbe = { kind: 'file', path: '{{ x }}' },
  extra: Partial<PuniVerifyCase> = {},
): PuniVerifyCase => ({
  ...{ id, leaf: '040.2', claim: 'c', probe, expect: { exists: true }, break: broken },
  ...extra,
});

const ids = (batches: readonly (readonly PuniVerifyCase[])[]) =>
  batches.map((batch) => batch.map((one) => one.id));

describe('[p10] which breaks run alone', () => {
  test.each([
    ["sed -i 's/a/b/' /etc/ssh/sshd_config.d/10-puni.conf && systemctl try-restart ssh.service"],
    ['nft delete table inet puni'],
    ['true; reboot'],
  ])('%s batches unless its case says break_alone', (broken) => {
    expect(aloneBecause(caseOf('bast.a', broken))).toBeUndefined();
    expect(aloneBecause(caseOf('bast.a', broken, undefined, { breakAlone: 'it cuts SSH' }))).toBe(
      'it cuts SSH',
    );
  });

  test('a probe of SSH or the firewall batches too', () => {
    expect(aloneBecause(caseOf('bast.a', 'true', { kind: 'sshd', user: 'root' }))).toBeUndefined();
    expect(
      aloneBecause(caseOf('bast.a', 'true', { kind: 'nft', family: 'inet', table: 't' })),
    ).toBeUndefined();
  });
});

describe('[p10] what a break and its probe name', () => {
  test('paths, units, users and packages, and no template', () => {
    expect([
      ...targetsOf(
        caseOf('plat.a', 'usermod --shell /bin/bash caddy && systemctl stop caddy.service', {
          kind: 'command',
          argv: ['/usr/local/bin/k3s', '{{ path }}'],
        }),
      ),
    ]).toEqual(['/bin/bash', 'caddy.service', 'user:caddy', '/usr/local/bin/k3s']);
    expect([
      ...targetsOf(
        caseOf(
          'common.a',
          'DEBIAN_FRONTEND=noninteractive apt-get -oDPkg::Lock::Timeout=300 remove -y -q lnav',
          {
            kind: 'service',
            unit: 'otelcol-contrib',
          },
        ),
      ),
    ]).toEqual(['package:lnav', 'otelcol-contrib.service']);
  });

  test('nft tables, and no unit a break only restarts or reloads', () => {
    expect([
      ...targetsOf(
        caseOf(
          'bast.a',
          "nft delete rule inet puni_bastion input handle $(nft -a list chain inet puni_bastion input | awk '{ print }')",
          { kind: 'nft', family: 'inet', table: 'puni' },
        ),
      ),
    ]).toEqual(['nft:inet puni_bastion', 'nft:inet puni']);
    expect([
      ...targetsOf(
        caseOf(
          'common.a',
          'chmod 0600 /etc/x.conf && systemctl try-restart ssh.service && systemctl daemon-reload',
          { kind: 'sshd', user: 'root' },
        ),
      ),
    ]).toEqual(['/etc/x.conf']);
    expect([
      ...targetsOf(
        caseOf('common.a', 'systemctl daemon-reload\nsystemctl stop sample.service', {
          kind: 'file',
          path: '{{ x }}',
        }),
      ),
    ]).toEqual(['sample.service']);
  });
});

describe('[p10] batches of breaks', () => {
  test('breaks naming different things share a batch, in file order', () => {
    expect(
      ids(
        breakBatches([
          caseOf('a', 'chmod 0700 /usr/local/sbin/puni-guard'),
          caseOf('b', 'nft add table inet filter'),
          caseOf('c', 'rm /etc/systemd/journald.conf.d/10-puni.conf'),
          caseOf('d', 'chmod 0644 /etc/otelcol-contrib/config.yaml'),
        ]),
      ),
    ).toEqual([['a', 'b', 'c', 'd']]);
  });

  test('breaks that name one path, or a path under another, or one unit, never share a batch', () => {
    expect(
      ids(
        breakBatches([
          caseOf('a', 'chmod 0644 /etc/caddy/Caddyfile'),
          caseOf('b', "sed -i 's/x/y/' /etc/caddy/Caddyfile"),
          caseOf('c', 'chmod 0700 /opt/puni-openclaw'),
          caseOf('d', 'chmod 0600 /opt/puni-openclaw/*/package-lock.json'),
          caseOf('e', 'systemctl disable --now k3s.service'),
          caseOf('f', 'true', { kind: 'service', unit: 'k3s' }),
        ]),
      ),
    ).toEqual([
      ['a', 'c', 'e'],
      ['b', 'd', 'f'],
    ]);
  });

  test('a unit, a user or a package meets a path one of whose segments is its name', () => {
    expect(
      ids(
        breakBatches([
          caseOf('a', 'systemctl disable --now k3s.service'),
          caseOf(
            'b',
            'cp /bin/true /usr/local/bin/k3s.new && mv -f /usr/local/bin/k3s.new /usr/local/bin/k3s',
          ),
          caseOf('c', 'chmod 0644 /etc/rancher/k3s/config.yaml'),
          caseOf('d', 'usermod --shell /bin/bash caddy'),
          caseOf('e', 'chmod 0644 /etc/caddy/Caddyfile'),
        ]),
      ),
    ).toEqual([
      ['a', 'd'],
      ['b', 'c', 'e'],
    ]);
  });

  test('cases of one role share a batch when their breaks and probes name nothing alike', () => {
    expect(
      ids(
        breakBatches([
          caseOf('common.collector.runs', 'systemctl disable --now otelcol-contrib.service'),
          caseOf('common.collector.mode', 'chmod 0644 /etc/otel/x.yaml'),
        ]),
      ),
    ).toEqual([['common.collector.runs', 'common.collector.mode']]);
  });

  test('breaks of different SSH settings in one file meet by it; those of different files batch', () => {
    const restart = ' && systemctl try-restart ssh.service';
    const sshd = { kind: 'sshd', user: 'root' } as const;
    expect(
      ids(
        breakBatches([
          caseOf('a', `sed -i 's/^A .*/A x/' /etc/ssh/sshd_config.d/10-puni.conf${restart}`, sshd),
          caseOf('b', `sed -i 's/^B .*/B x/' /etc/ssh/sshd_config.d/10-puni.conf${restart}`, sshd),
          caseOf('c', `sed -i 's/C/D/' /etc/ssh/sshd_config.d/20-puni-jump.conf${restart}`, sshd),
          caseOf('d', 'nft delete table inet puni', { kind: 'nft', family: 'inet', table: 'puni' }),
          caseOf('e', 'true', { kind: 'nft', family: 'inet', table: 'puni' }),
          caseOf('f', 'true', undefined, { breakAlone: 'it cuts SSH' }),
        ]),
      ),
    ).toEqual([['a', 'c', 'd'], ['b', 'e'], ['f']]);
  });

  test('a case whose probe reads what another breaks does not share its batch', () => {
    expect(
      ids(
        breakBatches([
          caseOf('a', 'systemctl stop otelcol-first.service'),
          caseOf('b', 'chmod 0600 /x', { kind: 'service', unit: 'otelcol-first.service' }),
        ]),
      ),
    ).toEqual([['a'], ['b']]);
  });

  test(`a batch holds at most ${String(largestBatch)} breaks, and a case with no break is in none`, () => {
    const many = Array.from({ length: largestBatch + 1 }, (_, index) =>
      caseOf(`c${String(index)}`, `chmod 0600 /f${String(index)}`),
    );
    const batches = breakBatches([
      ...many,
      {
        id: 'n',
        leaf: '040.2',
        claim: 'c',
        probe: { kind: 'file', path: '/n' },
        expect: {},
        noBreak: 'why',
      },
    ]);
    expect(batches.map((batch) => batch.length)).toEqual([largestBatch, 1]);
  });
});

const inventory = {
  listening: [],
  services: [],
  users: [],
  authorizedKeys: {},
  nftTables: [],
  packages: [],
};

const file: PuniCaseFile = {
  cases: ['common.ssh.a', 'common.collector.a', 'bast.jump.a', 'bast.firewall.a'].map((id) =>
    caseOf(id, 'true'),
  ),
  roles: {
    guard: ['common.ssh', 'bast.firewall'],
    otel_collector: ['common.collector'],
    bastion: ['bast'],
  },
  inventory,
  scenarios: [],
};

describe('[p10] the roles a repair applies', () => {
  test('the roles the case file names for any of the cases, in its order', () => {
    expect(
      rolesOfCases([{ id: 'bast.firewall.a' }, { id: 'common.collector.a' }], file.roles),
    ).toEqual(['guard', 'otel_collector', 'bastion']);
    expect(rolesOfCases([{ id: 'bast.jump.a' }], file.roles)).toEqual(['bastion']);
  });
});

describe('[p10] what a quick test breaks', () => {
  test("a role's change breaks the cases the case files name for it", () => {
    const picked = quickBreaks(file, 'bast', ['roles/guard/tasks/main.yml'], nodeTypes);
    expect(picked).toEqual({
      every: false,
      ids: new Set(['common.ssh.a', 'bast.firewall.a']),
      roles: ['guard'],
    });
  });

  test("another type's role, playbook or tests break nothing; no change breaks nothing", () => {
    expect(
      quickBreaks(
        file,
        'bast',
        ['roles/k3s_server/tasks/main.yml', 'playbooks/plat.yml', 'tests/plat/cases.yml'],
        nodeTypes,
      ),
    ).toEqual({ every: false, ids: new Set(), roles: [] });
  });

  test.each([
    'playbooks/bast.yml',
    'tests/bast/cases.yml',
    'tests/common/cases.yml',
    'versions.json',
    'controller/Containerfile',
    'tests/vm/Containerfile',
  ])('a change to %s breaks every case', (path) => {
    expect(quickBreaks(file, 'bast', ['roles/guard/x', path], nodeTypes)).toEqual({
      every: true,
      why: `${path} changed`,
    });
  });
});

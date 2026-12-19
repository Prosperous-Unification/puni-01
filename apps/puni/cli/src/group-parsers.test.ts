import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { burokratParser, dashParser, navigatorParser } from './root-parser';

describe('[p10] [smoke] burokratParser', () => {
  test('a bare group asks for the group help', () => {
    expect(parse(burokratParser, [])).toEqual({ success: true, value: { kind: 'help', path: [] } });
  });

  test('a bare wiki asks for the wiki help', () => {
    expect(parse(burokratParser, ['wiki'])).toEqual({
      success: true,
      value: { kind: 'help', path: ['wiki'] },
    });
  });

  test('wiki map takes an empty argument, for the command to refuse by name', () => {
    expect(parse(burokratParser, ['wiki', 'map', ''])).toEqual({
      success: true,
      value: { kind: 'burokrat wiki map', partition: '' },
    });
  });

  test.each(['repo', 'adr', 'record', 'change', 'assess', 'review', 'skills'])(
    'a bare %s asks for its help',
    (group) => {
      expect(parse(burokratParser, [group])).toEqual({
        success: true,
        value: { kind: 'help', path: [group] },
      });
    },
  );

  test.each([
    ['wiki map', { kind: 'burokrat wiki map', partition: undefined }],
    ['wiki map dash/ops', { kind: 'burokrat wiki map', partition: 'dash/ops' }],
    [
      'wiki glossary',
      {
        kind: 'burokrat wiki glossary',
        search: undefined,
        section: undefined,
        json: false,
        term: undefined,
      },
    ],
    [
      'wiki glossary leaf',
      {
        kind: 'burokrat wiki glossary',
        search: undefined,
        section: undefined,
        json: false,
        term: 'leaf',
      },
    ],
    ['skills install --platform claude', { kind: 'burokrat skills install', platform: 'claude' }],
    [
      'review start --request r.json --state s.json',
      { kind: 'burokrat review start', request: 'r.json', state: 's.json' },
    ],
    ['review next --state s.json', { kind: 'burokrat review next', state: 's.json' }],
    [
      'review submit --state s.json --result r.json',
      { kind: 'burokrat review submit', state: 's.json', responseFile: 'r.json' },
    ],
    [
      'review file --state s.json --title T --topics a --summary S',
      { kind: 'burokrat review file', state: 's.json', title: 'T', topics: 'a', summary: 'S' },
    ],
    [
      'record list --kind plan',
      { kind: 'burokrat record list', recordKind: 'plan', current: false, json: false },
    ],
    [
      'record list --kind adr --current --json',
      { kind: 'burokrat record list', recordKind: 'adr', current: true, json: true },
    ],
    [
      'record status nav/plans/x.md 040-completed',
      { kind: 'burokrat record status', record: 'nav/plans/x.md', status: '040-completed' },
    ],
    ['record versions', { kind: 'burokrat record versions' }],
    ['principles', { kind: 'burokrat principles' }],
    ['priorities', { kind: 'burokrat priorities' }],
    ['assess templates --json', { kind: 'burokrat assess templates', json: true }],

    [
      'check',
      {
        kind: 'burokrat check',
        repo: undefined,
        project: undefined,
        crossProjectLinks: false,
        staged: false,
        commits: undefined,
        merged: false,
      },
    ],
    [
      'check --project puni-dash',
      {
        kind: 'burokrat check',
        repo: undefined,
        project: 'puni-dash',
        crossProjectLinks: false,
        staged: false,
        commits: undefined,
        merged: false,
      },
    ],
    [
      'check --repo system-records',
      {
        kind: 'burokrat check',
        repo: 'system-records',
        project: undefined,
        crossProjectLinks: false,
        staged: false,
        commits: undefined,
        merged: false,
      },
    ],
    [
      'check --commits main..HEAD',
      {
        kind: 'burokrat check',
        repo: undefined,
        project: undefined,
        crossProjectLinks: false,
        staged: false,
        commits: 'main..HEAD',
        merged: false,
      },
    ],
    ['repo init --name shop', { kind: 'burokrat repo init', name: 'shop', owner: undefined }],
    [
      'repo init --owner acme --name shop',
      { kind: 'burokrat repo init', name: 'shop', owner: 'acme' },
    ],
    ['repo upgrade', { kind: 'burokrat repo upgrade' }],
    [
      'adr add --title T --topics a,b --summary S',
      {
        kind: 'burokrat adr add',
        title: 'T',
        topics: 'a,b',
        summary: 'S',
        bodyFile: undefined,
        supersedes: undefined,
        status: undefined,
      },
    ],
    [
      'adr add --summary S --body-file b.md --topics a --title T',
      {
        kind: 'burokrat adr add',
        title: 'T',
        topics: 'a',
        summary: 'S',
        bodyFile: 'b.md',
        supersedes: undefined,
        status: undefined,
      },
    ],
    [
      'assess outcomes --since 2026-11-22T00:00:00Z --until 2026-11-24T00:00:00Z --json',
      {
        kind: 'burokrat assess outcomes',
        since: '2026-11-22T00:00:00Z',
        until: '2026-11-24T00:00:00Z',
        rateCard: undefined,
        claudeProjects: [],
        codexSessions: [],
        json: true,
      },
    ],
  ] as const)('%s parses to its command', (line, value) => {
    expect(parse(burokratParser, line.split(' '))).toEqual({ success: true, value });
  });

  test.each([
    'stray',
    '--bogus',
    'wiki stray',
    'review submit --state s.json',
    'skills install --platform unknown',
    'wiki --bogus',
    'wiki map --check',
    'wiki map dash ops',
    'wiki glossary leaf run',
    'wiki glossary --all',
    'wiki index',
    'check --bogus',
    'check stray',
    'check --project',
    'check --repo system-docs',
    'repo init',
    'repo init --owner acme',
    'repo init --name',
    'repo init --name x --bogus',
    'repo upgrade --bogus',
    'repo upgrade stray',
    'adr add',
    'adr add --title T --topics a',
    'adr stray',
    'change archive',
    'assess outcomes',
    'assess outcomes --since 2026-11-22T00:00:00Z',
    'assess outcomes --until 2026-11-24T00:00:00Z --since',
    'assess stray',
  ])('%s is refused', (line) => {
    expect(parse(burokratParser, line.split(' ')).success).toBe(false);
  });
});

describe('[p20] navigatorParser', () => {
  test.each([
    ['', { kind: 'help', path: [] }],
    [
      'settings migrate --apply --commit c --digest d',
      { kind: 'navigator settings migrate', isApplying: true, commit: 'c', digest: 'd' },
    ],
    [
      'settings explain plan --strictness strict',
      {
        kind: 'navigator settings explain',
        preset: undefined,
        target: 'plan',
        ref: 'HEAD',
        strictness: 'strict',
        size: 'normal',
        set: undefined,
        compare: false,
        scenario: 'example',
        history: undefined,
        json: false,
      },
    ],
    ['plan', { kind: 'help', path: ['plan'] }],
    [
      'plan impact --point f-3 nav/plans/x.md',
      {
        kind: 'navigator plan impact',
        point: 'f-3',
        option: undefined,
        json: false,
        path: 'nav/plans/x.md',
      },
    ],
    [
      'plan impact --point f-3 --option b --json nav/plans/x.md',
      {
        kind: 'navigator plan impact',
        point: 'f-3',
        option: 'b',
        json: true,
        path: 'nav/plans/x.md',
      },
    ],
    [
      'plan export --format wbs-plan nav/plans/x.md',
      {
        kind: 'navigator plan export',
        format: 'wbs-plan',
        budgetFactor: 1,
        timezone: 'UTC',
        path: 'nav/plans/x.md',
      },
    ],
    [
      'plan export nav/plans/x.md --timezone Europe/Paris --budget-factor 2.5 --format wbs-plan',
      {
        kind: 'navigator plan export',
        format: 'wbs-plan',
        budgetFactor: 2.5,
        timezone: 'Europe/Paris',
        path: 'nav/plans/x.md',
      },
    ],
    ['research', { kind: 'help', path: ['research'] }],
    ['idea', { kind: 'help', path: ['idea'] }],
    ['progress', { kind: 'help', path: ['progress'] }],
    [
      'plan add --title T --topics a,b --summary S',
      {
        kind: 'navigator plan add',
        title: 'T',
        topics: 'a,b',
        summary: 'S',
        bodyFile: undefined,
        supersedes: undefined,
        status: undefined,
      },
    ],
    [
      'plan add --summary S --body-file b.md --topics a --title T',
      {
        kind: 'navigator plan add',
        title: 'T',
        topics: 'a',
        summary: 'S',
        bodyFile: 'b.md',
        supersedes: undefined,
        status: undefined,
      },
    ],
    [
      'plan add --title T --topics a --summary S --supersedes nav/plans/x.md',
      {
        kind: 'navigator plan add',
        title: 'T',
        topics: 'a',
        summary: 'S',
        bodyFile: undefined,
        supersedes: 'nav/plans/x.md',
        status: undefined,
      },
    ],
    [
      'research add --title T --topics a --summary S --body-file b.md',
      {
        kind: 'navigator research add',
        title: 'T',
        topics: 'a',
        summary: 'S',
        bodyFile: 'b.md',
        supersedes: undefined,
        status: undefined,
      },
    ],
    [
      'idea add --title T --topics a --summary S --status 020-confirmed --asked Q --due 2031-07-01 --condition A --condition B',
      {
        kind: 'navigator idea add',
        title: 'T',
        topics: 'a',
        summary: 'S',
        bodyFile: undefined,
        supersedes: undefined,
        status: '020-confirmed',
        asked: 'Q',
        due: '2031-07-01',
        conditions: ['A', 'B'],
      },
    ],
    [
      'idea due --on 2031-07-01 --json',
      { kind: 'navigator idea due', on: '2031-07-01', json: true },
    ],
    ['idea due', { kind: 'navigator idea due', on: undefined, json: false }],
  ] as const)('%j parses to %j', (line, value) => {
    expect(parse(navigatorParser, line.split(' ').filter(Boolean))).toEqual({
      success: true,
      value,
    });
  });

  test.each([
    'idea add --title T --topics a --summary S --due 2031-07-01 --condition A',
    'stray',
    'plan stray',
    'plan export nav/plans/x.md',
    'plan export --format wbs-plan',
    'plan export --format csv nav/plans/x.md',
    'plan export --format wbs-plan --budget-factor two nav/plans/x.md',
    'research add',
    'research add --title T --topics a',
    'research stray',
    'idea add --title T --topics a',
    'idea add --title T --topics a --summary S --due 2031-07-01',
    'idea due --on',
    'idea stray',
    'progress admit',
    'plan add',
    'plan add --title T --topics a',
    'plan add --title T --topics a --summary S --bogus',
  ])('%s is refused', (line) => {
    expect(parse(navigatorParser, line.split(' ')).success).toBe(false);
  });
});

describe('[p20] dashParser', () => {
  test.each([
    ['', { kind: 'help', path: [] }],
    ['ops', { kind: 'help', path: ['ops'] }],
    ...(
      [
        'run',
        'progress',
        'resources',
        'release',
        'ci',
        'admission',
        'authority',
        'mcp',
        'auth',
        'pool',
        'ui',
      ] as const
    ).map((group) => [group, { kind: 'help', path: [group] }] as const),
    ['ops node ssh n1', { kind: 'dash ops node ssh', node: 'n1', command: [] }],
    [
      'ops node ssh n1 -- hostname',
      { kind: 'dash ops node ssh', node: 'n1', command: ['hostname'] },
    ],
    [
      'ops node ssh n1 sh -c true -- x',
      { kind: 'dash ops node ssh', node: 'n1', command: ['sh', '-c', 'true', '--', 'x'] },
    ],
    [
      'ops node ssh n1 -- -v --help',
      { kind: 'dash ops node ssh', node: 'n1', command: ['-v', '--help'] },
    ],
    [
      'ops k3s get pods -n kube-system -o wide',
      { kind: 'dash ops k3s', args: ['get', 'pods', '-n', 'kube-system', '-o', 'wide'] },
    ],
    ['ops k3s get --help', { kind: 'dash ops k3s', args: ['get', '--help'] }],
    ['ops k3s -- -n x get', { kind: 'dash ops k3s', args: ['-n', 'x', 'get'] }],
    [
      'ops k9s',
      {
        kind: 'dash ops k9s',
        node: undefined,
        testVm: undefined,
        port: undefined,
        readOnly: false,
        write: false,
        kubeconfigOnly: false,
      },
    ],
    [
      'ops k9s m1plat1 --port 20443 --write',
      {
        kind: 'dash ops k9s',
        node: 'm1plat1',
        testVm: undefined,
        port: 20443,
        readOnly: false,
        write: true,
        kubeconfigOnly: false,
      },
    ],
    [
      'ops k9s --test-vm t1plat1 --read-only --kubeconfig-only',
      {
        kind: 'dash ops k9s',
        node: undefined,
        testVm: 't1plat1',
        port: undefined,
        readOnly: true,
        write: false,
        kubeconfigOnly: true,
      },
    ],
    [
      'ops k9s m1plat1 --test-vm t1plat1 --read-only --write',
      {
        kind: 'dash ops k9s',
        node: 'm1plat1',
        testVm: 't1plat1',
        port: undefined,
        readOnly: true,
        write: true,
        kubeconfigOnly: false,
      },
    ],
    [
      'ops dashboard workflows',
      { kind: 'dash ops dashboard', dashboard: 'workflows', port: undefined, testVm: undefined },
    ],
    [
      'ops dashboard argocd --port 9443 --test-vm t1plat1',
      { kind: 'dash ops dashboard', dashboard: 'argocd', port: 9443, testVm: 't1plat1' },
    ],
    [
      'ops node converge t1bast1 --test-vms',
      {
        kind: 'dash ops node converge',
        node: 't1bast1',
        testVms: true,
        vars: undefined,
        apply: false,
        yes: false,
        state: undefined,
      },
    ],
    [
      'ops node converge m1plat1 --vars v.json --apply --yes --state s.sqlite',
      {
        kind: 'dash ops node converge',
        node: 'm1plat1',
        testVms: false,
        vars: 'v.json',
        apply: true,
        yes: true,
        state: 's.sqlite',
      },
    ],
    [
      'ops node verify m2bast1',
      {
        kind: 'dash ops node verify',
        node: 'm2bast1',
        inventory: 'records',
        vars: undefined,
        json: false,
      },
    ],
    [
      'ops node verify t1bast1 --inventory test-vms --vars v.json --json',
      {
        kind: 'dash ops node verify',
        node: 't1bast1',
        inventory: 'test-vms',
        vars: 'v.json',
        json: true,
      },
    ],
    [
      'ops vm test bast',
      { kind: 'dash ops vm test', types: ['bast'], quick: false, keep: false, json: false },
    ],
    [
      'ops vm test bast agentproxy --quick --keep --json',
      {
        kind: 'dash ops vm test',
        types: ['bast', 'agentproxy'],
        quick: true,
        keep: true,
        json: true,
      },
    ],
    ['ops vm', { kind: 'help', path: ['ops', 'vm'] }],
    ['ops node', { kind: 'help', path: ['ops', 'node'] }],
    ['ops node list', { kind: 'dash ops node list', inventory: 'records', json: false }],
    [
      'ops node list --inventory test-vms --json',
      { kind: 'dash ops node list', inventory: 'test-vms', json: true },
    ],
    ['ops vm up t1bast1 2201', { kind: 'dash ops vm up', name: 't1bast1', port: 2201 }],
    ['ops vm down t1bast1', { kind: 'dash ops vm down', target: { name: 't1bast1' } }],
    ['ops vm down --all', { kind: 'dash ops vm down', target: { all: true } }],
    ['ops services', { kind: 'help', path: ['ops', 'services'] }],
    ['ops services up', { kind: 'dash ops services up', services: [], target: undefined }],
    [
      'ops services up keycloak --target local',
      { kind: 'dash ops services up', services: ['keycloak'], target: 'local' },
    ],
    [
      'ops services down',
      { kind: 'dash ops services down', services: [], target: undefined, force: false },
    ],
    [
      'ops services down postgres keycloak --target local --force',
      {
        kind: 'dash ops services down',
        services: ['postgres', 'keycloak'],
        target: 'local',
        force: true,
      },
    ],
    ['ops certs ca platform', { kind: 'dash ops certs ca', authority: 'platform' }],
    [
      'ops certs issue m1plat1 --ca platform --use server --address a1 --address a2',
      {
        kind: 'dash ops certs issue',
        name: 'm1plat1',
        authority: 'platform',
        use: 'server',
        addresses: ['a1', 'a2'],
      },
    ],
    [
      'run log --title T --topics a,b --summary S',
      {
        kind: 'dash run log',
        title: 'T',
        topics: 'a,b',
        summary: 'S',
        bodyFile: undefined,
        supersedes: undefined,
        status: undefined,
      },
    ],
    ['resources create --name p', { kind: 'dash resources create', name: 'p', from: 'HEAD' }],
    [
      'resources create --from v1 --name p',
      { kind: 'dash resources create', name: 'p', from: 'v1' },
    ],
    ['resources list', { kind: 'dash resources list' }],
    [
      'resources exec p -- git status --short',
      { kind: 'dash resources exec', name: 'p', command: ['git', 'status', '--short'] },
    ],
    ['resources remove p', { kind: 'dash resources remove', name: 'p', force: false }],
    ['resources remove p --force', { kind: 'dash resources remove', name: 'p', force: true }],
    ['ci version', { kind: 'dash ci version' }],
    ['ui add button', { kind: 'dash ui add', component: 'button' }],
    ['ui test-browser puni-ui-kit', { kind: 'dash ui test-browser', project: 'puni-ui-kit' }],
    [
      'ui design-system --title T --out tree',
      { kind: 'dash ui design-system', title: 'T', out: 'tree' },
    ],
    [
      'ui design-check canvas/Probe.dc.html canvas',
      { kind: 'dash ui design-check', paths: ['canvas/Probe.dc.html', 'canvas'] },
    ],
  ] as const)('%j parses to %j', (line, value) => {
    expect(parse(dashParser, line.split(' ').filter(Boolean))).toEqual({ success: true, value });
  });

  test.each([
    'stray',
    'ops stray',
    'ops ssh n1',
    'ops verify m2bast1',
    'ops converge t1bast1',
    'ops test bast',
    'ops node list --inventory elsewhere',
    'ops node ssh',
    'ops node ssh -x',
    'ops k3s',
    'ops k3s -n x get',
    'ops k9s m1plat1 m2plat1',
    'ops k9s --port 80',
    'ops k9s --port 65536',
    'ops k9s --port x',
    'ops k9s --test-vm',
    'ops k9s --readonly',
    'ops node converge',
    'ops node converge t1bast1 --vars',
    'ops node verify',
    'ops node verify t1bast1 --inventory elsewhere',
    'ops vm up t1bast1',
    'ops vm up t1bast1 22',
    'ops vm up t1bast1 port',
    'ops vm down',
    'run log',
    'run log --title T --topics a',
    'run start',
    'progress record',
    'resources init',
    'resources create',
    'resources list x',
    'resources remove',
    'resources remove p --hard',
    'release plan',
    'ci stray',
    'ci version --dirty',
    'admission submit',
    'authority inspect',
    'mcp token',
    'pool import',
    'ui add',
    'ui test-browser',
    'ui design-system tree',
    'ui design-check',
  ])('%s is refused', (line) => {
    expect(parse(dashParser, line.split(' ')).success).toBe(false);
  });
});

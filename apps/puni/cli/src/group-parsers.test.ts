import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { burokratParser, dashParser, navigatorParser } from './root-parser';

describe('burokratParser', () => {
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
  ] as const)('%s parses to its leaf', (line, value) => {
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

describe('navigatorParser', () => {
  test.each([
    ['', { kind: 'help', path: [] }],
    ['inspection', { kind: 'help', path: ['inspection'] }],
    ['inspection advance --input {}', { kind: 'navigator inspection advance', input: '{}' }],
    [
      'inspection answer --state s --id i --ticket 1 --finish reject --reason R',
      {
        kind: 'navigator inspection answer',
        state: 's',
        id: 'i',
        ticket: 1,
        question: undefined,
        version: undefined,
        choice: undefined,
        other: undefined,
        note: undefined,
        defer: false,
        finish: 'reject',
        reason: 'R',
      },
    ],
    ['intent', { kind: 'help', path: ['intent'] }],
    ['intent advance --input {}', { kind: 'navigator intent advance', input: '{}' }],
    ['plan', { kind: 'help', path: ['plan'] }],
    [
      'plan status nav/plans/x.md in-progress',
      { kind: 'navigator plan status', plan: 'nav/plans/x.md', status: 'in-progress' },
    ],
    ['plan advance --input {}', { kind: 'navigator plan advance', input: '{}' }],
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
      },
    ],
  ] as const)('%j parses to %j', (line, value) => {
    expect(parse(navigatorParser, line.split(' ').filter(Boolean))).toEqual({
      success: true,
      value,
    });
  });

  test.each([
    'stray',
    'plan stray',
    'plan advance',
    'plan export nav/plans/x.md',
    'plan export --format wbs-plan',
    'plan export --format csv nav/plans/x.md',
    'plan export --format wbs-plan --budget-factor two nav/plans/x.md',
    'inspection advance',
    'intent advance',
    'intent stray',
    'inspection answer --state s --ticket 1 --question Q1 --version 2 --choice Q1.a',
    'inspection answer --state s --id i --ticket 0',
    'inspection answer --state s --id i --ticket 1 --finish perhaps',
    'research add',
    'research add --title T --topics a',
    'research stray',
    'progress admit',
    'plan add',
    'plan add --title T --topics a',
    'plan add --title T --topics a --summary S --bogus',
  ])('%s is refused', (line) => {
    expect(parse(navigatorParser, line.split(' ')).success).toBe(false);
  });
});

describe('dashParser', () => {
  test.each([
    ['', { kind: 'help', path: [] }],
    ['ops', { kind: 'help', path: ['ops'] }],
    ...(
      ['run', 'progress', 'resources', 'release', 'admission', 'authority', 'mcp', 'pool'] as const
    ).map((group) => [group, { kind: 'help', path: [group] }] as const),
    ['ops ssh n1', { kind: 'dash ops ssh', node: 'n1', command: [] }],
    ['ops ssh n1 -- hostname', { kind: 'dash ops ssh', node: 'n1', command: ['hostname'] }],
    [
      'ops ssh n1 sh -c true -- x',
      { kind: 'dash ops ssh', node: 'n1', command: ['sh', '-c', 'true', '--', 'x'] },
    ],
    ['ops ssh n1 -- -v --help', { kind: 'dash ops ssh', node: 'n1', command: ['-v', '--help'] }],
    [
      'ops k3s get pods -n kube-system -o wide',
      { kind: 'dash ops k3s', args: ['get', 'pods', '-n', 'kube-system', '-o', 'wide'] },
    ],
    ['ops k3s get --help', { kind: 'dash ops k3s', args: ['get', '--help'] }],
    ['ops k3s -- -n x get', { kind: 'dash ops k3s', args: ['-n', 'x', 'get'] }],
    [
      'run log --title T --topics a,b --summary S',
      {
        kind: 'dash run log',
        title: 'T',
        topics: 'a,b',
        summary: 'S',
        bodyFile: undefined,
        supersedes: undefined,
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
  ] as const)('%j parses to %j', (line, value) => {
    expect(parse(dashParser, line.split(' ').filter(Boolean))).toEqual({ success: true, value });
  });

  test.each([
    'stray',
    'ops stray',
    'ops ssh',
    'ops ssh -x',
    'ops k3s',
    'ops k3s -n x get',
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
    'admission submit',
    'authority inspect',
    'mcp token',
    'pool import',
  ])('%s is refused', (line) => {
    expect(parse(dashParser, line.split(' ')).success).toBe(false);
  });
});

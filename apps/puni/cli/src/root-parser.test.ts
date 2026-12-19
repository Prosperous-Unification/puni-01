import { describe, expect, test } from 'bun:test';
import cliPackage from '../package.json' with { type: 'json' };
import {
  listCommands,
  readInvocation as readProgramInvocation,
  PuniUsageRefused,
} from '@puni-monorepo/shared-command';
import { rulesUpgradeCommand } from '@puni-monorepo/shared-checkout';
import { type PuniRoleName, puniProgram } from './root-parser';

function readInvocation(args: readonly string[], stdout: (text: string) => void) {
  return readProgramInvocation(puniProgram, args, stdout);
}

function readPrinted(args: readonly string[]): string {
  let printed = '';
  const invocation = readInvocation(args, (text) => {
    printed += text;
  });
  expect(invocation).toEqual({ kind: 'printed' });
  return printed;
}

function readRefusal(args: readonly string[]): { message: string; printed: string } {
  let printed = '';
  try {
    readInvocation(args, (text) => {
      printed += text;
    });
  } catch (refusal) {
    expect(refusal).toBeInstanceOf(PuniUsageRefused);
    if (!(refusal instanceof PuniUsageRefused)) throw refusal;
    return { message: refusal.message, printed };
  }
  throw new Error(`${args.join(' ')} was not refused`);
}

/** The names in the command list of a help page: two-space indent, then the term. */
function readListedNames(help: string): string[] {
  return [...help.matchAll(/^ {2}(\S+)/gmu)].map((match) => match[1] ?? '');
}

const spellings: readonly (readonly [string, PuniRoleName])[] = [
  ['navigator', 'navigator'],
  ['nav', 'navigator'],
  ['n', 'navigator'],
  ['dash', 'dash'],
  ['d', 'dash'],
  ['burokrat', 'burokrat'],
  ['bur', 'burokrat'],
  ['b', 'burokrat'],
];

describe('readInvocation', () => {
  test.each(spellings)('[p10] [smoke] %s selects %s', (spelling, group) => {
    const invocation: unknown = readInvocation([spelling], () => undefined);
    expect(invocation).toEqual({
      kind: 'command',
      command: { group, request: { kind: 'help', path: [] } },
    });
  });

  test.each([
    ['b wiki map', { kind: 'burokrat wiki map', partition: undefined }],
    ['b wiki map dash', { kind: 'burokrat wiki map', partition: 'dash' }],
    [
      'b wiki glossary',
      {
        kind: 'burokrat wiki glossary',
        search: undefined,
        section: undefined,
        json: false,
        term: undefined,
      },
    ],
    [
      'b wiki glossary plan-leaf',
      {
        kind: 'burokrat wiki glossary',
        search: undefined,
        section: undefined,
        json: false,
        term: 'plan-leaf',
      },
    ],
    [
      'bur check',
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
      'b check --project puni-dash',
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
      'b check --repo system-records',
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
  ] as const)('[p20] %s selects %j', (line, request) => {
    expect(readInvocation(line.split(' '), () => undefined)).toEqual({
      kind: 'command',
      command: { group: 'burokrat', request },
    });
  });

  test.each([
    [
      'd ops node ssh n1 -- hostname',
      'dash',
      { kind: 'dash ops node ssh', node: 'n1', command: ['hostname'] },
    ],
    ['d ops k3s get nodes', 'dash', { kind: 'dash ops k3s', args: ['get', 'nodes'] }],
    [
      'd ops k9s m1plat1 --kubeconfig-only',
      'dash',
      {
        kind: 'dash ops k9s',
        node: 'm1plat1',
        testVm: undefined,
        port: undefined,
        readOnly: false,
        write: false,
        kubeconfigOnly: true,
      },
    ],
    [
      'd ops dashboard argocd',
      'dash',
      { kind: 'dash ops dashboard', dashboard: 'argocd', port: undefined, testVm: undefined },
    ],
    [
      'n plan add --title T --topics a --summary S',
      'navigator',
      {
        kind: 'navigator plan add',
        title: 'T',
        topics: 'a',
        summary: 'S',
        bodyFile: undefined,
        supersedes: undefined,
      },
    ],
  ] as const)('[p20] %s selects %s %j', (line, group, request) => {
    const invocation: unknown = readInvocation(line.split(' '), () => undefined);
    expect(invocation).toEqual({
      kind: 'command',
      command: { group, request },
    });
  });

  test.each([
    ['d ops', ['node', 'k3s', 'k9s', 'vm', 'services', 'certs', 'dashboard']],
    ['d ops node', ['list', 'ssh', 'converge', 'verify']],
    ['d ops vm', ['up', 'down', 'test']],
    ['d ui', ['add', 'test-browser', 'design-system', 'design-check']],
    ['n plan', ['add', 'export', 'impact']],
    ['n research', ['add']],
    ['n idea', ['add', 'due']],
    ['b repo', ['init', 'upgrade']],
    ['b adr', ['add']],
    ['b assess', ['outcomes', 'templates']],
    ['b review', ['start', 'next', 'submit', 'file']],
    ['b skills', ['install', 'route']],
    [
      'd',
      [
        'ops',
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
      ],
    ],
    ['n', ['plan', 'settings', 'research', 'idea', 'progress']],
  ])('[p30] %s --help lists %j', (line, names) => {
    expect(readListedNames(readPrinted([...line.split(' '), '--help']))).toEqual(names);
  });

  test('[p30] b wiki --help prints the wiki help listing map and glossary', () => {
    const help = readPrinted(['b', 'wiki', '--help']);
    expect(help).toContain(
      'usage: puni burokrat wiki COMMAND [options]\nPrint the wiki map, and the terms of the glossary.',
    );
    expect(readListedNames(help)).toEqual(['map', 'glossary']);
  });

  test.each(spellings)('[p20] %s --help prints the %s help', (spelling, group) => {
    expect(readPrinted([spelling, '--help'])).toMatch(
      new RegExp(`^usage: puni ${group} COMMAND \\[options\\]  \\(alias: `, 'u'),
    );
  });

  test('[p30] b --help lists every burokrat group one level down and none of their options', () => {
    const help = readPrinted(['b', '--help']);
    expect(help).not.toContain('--commits');
    expect(readListedNames(help)).toEqual([
      'check',
      'principles',
      'priorities',
      'wiki',
      'repo',
      'adr',
      'record',
      'change',
      'skills',
      'review',
      'assess',
    ]);
  });

  test.each(['--help', 'help', ''])(
    '[p10] [smoke] root help `puni %s` lists exactly the three role groups and workflow',
    (line) => {
      const groups = readListedNames(readPrinted(line.split(' ').filter(Boolean))).filter(
        (name) => !['help', 'completion', '--help', '--version'].includes(name),
      );
      expect(groups).toEqual(['navigator', 'dash', 'burokrat', 'workflow']);
    },
  );

  test('[p30] root help gives each group its aliases and brief, and only the global options', () => {
    const help = readPrinted(['--help']);
    expect(help).toMatch(/^ {2}navigator \(nav, n\) {2}Plan: decide what to do\.$/mu);
    expect(help).toMatch(/^ {2}dash \(d\) {2}Execute and operate: do it\.$/mu);
    expect(help).toMatch(
      /^ {2}burokrat \(bur, b\) {2}Judge: decide whether it was done right\.$/mu,
    );
    expect(help).toMatch(
      /^ {2}workflow \(w\) {2}Run workflows: tasks across the roles, paused for agents\.$/mu,
    );
    expect(help).toContain(
      'global: --help; --help-format pretty|compact (env PUNI_HELP); --version',
    );
    expect(help).not.toContain('--state');
  });

  test('[p10] [smoke] --version prints the package version', () => {
    expect(readPrinted(['--version']).trim()).toBe(cliPackage.version);
  });

  test.each(['bash', 'zsh', 'fish'])('[p30] completion %s prints a script', (shell) => {
    expect(readPrinted(['completion', shell])).toContain('puni');
  });

  test.each([
    ['nope', 'Unexpected option or subcommand: `nope`.'],
    ['nav stray', 'Unexpected option or subcommand: `stray`.'],
    ['--bogus', 'Unexpected option or subcommand: `--bogus`.'],
    ['d --bogus', 'Unexpected option or subcommand: `--bogus`.'],
    ['b wiki nope', 'Unexpected option or subcommand: `nope`.'],
    ['d release plan', 'Unexpected option or subcommand: `plan`.'],
    ['n research stray', 'Unexpected option or subcommand: `stray`.'],
    ['b adr --bogus', 'Unexpected option or subcommand: `--bogus`.'],
    ['b wiki map --check', 'Unexpected option or subcommand: `--check`.'],
    ['b check --project', '`--project` requires `NAME`.'],
    ['d ops k3s', 'Expected a `KUBECTL_ARG`, but too few arguments.'],
    ['d ops node ssh', 'Expected a `NODE`, but too few arguments.'],
    ['d ops dashboard', 'Expected a `DASHBOARD`, but too few arguments.'],
    [
      'completion',
      'Missing shell name for completion. Generate shell completion script or provide completions.',
    ],
  ])('[p30] %s refuses in one line and prints nothing', (line, reason) => {
    expect(readRefusal(line.split(' '))).toEqual({ message: reason, printed: '' });
  });

  test('[p30] a wrapped refusal is joined into one line', () => {
    const token = `x${'y'.repeat(120)}`;
    expect(readRefusal([token]).message).toBe(`Unexpected option or subcommand: \`${token}\`.`);
  });
});

describe('[p20] the rules upgrade command', () => {
  test('the command check and the agents.rules remedy name is in the command tree', () => {
    expect(listCommands(puniProgram).map(({ path }) => path)).toContain(rulesUpgradeCommand);
  });
});

describe('[p20] listCommands', () => {
  test('walks the parser tree: every group and command by canonical path, with its brief', () => {
    expect(listCommands(puniProgram)).toEqual([
      { path: 'puni navigator', brief: 'Plan: decide what to do.' },
      { path: 'puni navigator plan', brief: 'File plans and export them.' },
      { path: 'puni navigator plan add', brief: 'File a plan in the records repository.' },
      {
        path: 'puni navigator plan export',
        brief: 'Write a filed plan as a file the WBS platform imports.',
      },
      {
        path: 'puni navigator plan impact',
        brief: 'Show what changing one decision of a filed plan reaches.',
      },
      { path: 'puni navigator settings', brief: 'Inspect workflow settings.' },
      {
        path: 'puni navigator settings migrate',
        brief: 'Preview or apply the live preset migration.',
      },
      {
        path: 'puni navigator settings explain',
        brief: 'Explain effective plan or build settings and compare levels.',
      },
      { path: 'puni navigator research', brief: 'File research in the records repository.' },
      { path: 'puni navigator research add', brief: 'File research in the records repository.' },
      {
        path: 'puni navigator idea',
        brief: 'File ideas kept for later in the records repository.',
      },
      {
        path: 'puni navigator idea add',
        brief: 'File an idea kept for later in the records repository.',
      },
      {
        path: 'puni navigator idea due',
        brief: 'List the waiting ideas whose due day has come, with their go conditions.',
      },
      {
        path: 'puni navigator progress',
        brief: 'Admit progress receipts and turn them into WBS commands.',
      },
      { path: 'puni dash', brief: 'Execute and operate: do it.' },
      { path: 'puni dash ops', brief: 'Reach the nodes of the inventory, and converge them.' },
      {
        path: 'puni dash ops node',
        brief: 'List the nodes, reach one over SSH, converge it or verify it.',
      },
      {
        path: 'puni dash ops node list',
        brief:
          "List the nodes of an inventory: each one's name, type and since when puni manages it.",
      },
      {
        path: 'puni dash ops node ssh',
        brief: 'Open a shell on a node, or run a command there.',
      },
      {
        path: 'puni dash ops node converge',
        brief: "Preview a node's playbook, or apply it once puni manages the node.",
      },
      {
        path: 'puni dash ops node verify',
        brief: 'Decide, read-only, whether a node is configured just right.',
      },
      {
        path: 'puni dash ops k3s',
        brief: 'Run kubectl on the node that runs the k3s server.',
      },
      {
        path: 'puni dash ops k9s',
        brief: "Open k9s on this machine against a node's k3s cluster, through SSH.",
      },
      {
        path: 'puni dash ops vm',
        brief: 'Start and remove throwaway test VMs, and test node types on them.',
      },
      {
        path: 'puni dash ops vm up',
        brief: "Start a throwaway test VM and add it to the test VMs' inventory.",
      },
      { path: 'puni dash ops vm down', brief: 'Remove a test VM, or every one.' },
      {
        path: 'puni dash ops vm test',
        brief: 'Test node types on fresh test VMs, breaking each case, and stamp them.',
      },
      {
        path: 'puni dash ops services',
        brief: 'Start, show, hand out and remove the Postgres and Keycloak that tests share.',
      },
      {
        path: 'puni dash ops services up',
        brief:
          "Start the shared test services from CI's pins, restart stopped ones in place, or keep the healthy ones.",
      },
      {
        path: 'puni dash ops services down',
        brief:
          'Remove shared test services; live Postgres leases, or a stopped Postgres whose leases cannot be read, refuse it unless forced.',
      },
      {
        path: 'puni dash ops services status',
        brief:
          "Show each shared service's health, port, pin, drift, memory, uptime and leases, and this host's test memory.",
      },
      {
        path: 'puni dash ops services env',
        brief: 'Print a shell line exporting the Keycloak URL; Postgres is handed out only by run.',
      },
      {
        path: 'puni dash ops services run',
        brief:
          'Run a command with the shared services that are up, and a Postgres database of its own.',
      },
      {
        path: 'puni dash ops certs',
        brief: 'Make the certificates servers send their telemetry with.',
      },
      {
        path: 'puni dash ops certs ca',
        brief: "Make a certificate authority the proxy server's collectors trust.",
      },
      {
        path: 'puni dash ops certs issue',
        brief: "Issue a node's or a collector's certificate, signed by an authority.",
      },
      {
        path: 'puni dash ops dashboard',
        brief:
          "Open Argo CD's or Argo Workflows' dashboard on this machine, read-only, until Ctrl-C.",
      },
      { path: 'puni dash run', brief: 'Record runs and their outcomes.' },
      {
        path: 'puni dash run log',
        brief: "Record a run's outcome as an assessment in the records repository.",
      },
      { path: 'puni dash progress', brief: 'Record operator progress as receipts.' },
      {
        path: 'puni dash resources',
        brief: 'Manage disposable worktrees and the commands run in them.',
      },
      {
        path: 'puni dash resources create',
        brief: 'Create a disposable worktree of the system-state repository.',
      },
      {
        path: 'puni dash resources list',
        brief: 'List the disposable worktrees and whether each is clean.',
      },
      { path: 'puni dash resources exec', brief: 'Run a command in a disposable worktree.' },
      {
        path: 'puni dash resources remove',
        brief: 'Remove a disposable worktree and its branch.',
      },
      { path: 'puni dash release', brief: 'Plan and run releases of a product.' },
      { path: 'puni dash ci', brief: 'Run what CI runs, on the cluster and on GitHub.' },
      {
        path: 'puni dash ci version',
        brief: 'Print the version of the commit checked out, marked when its tree has changes.',
      },
      {
        path: 'puni dash admission',
        brief: 'Submit candidates for admission and run their checks.',
      },
      {
        path: 'puni dash authority',
        brief: 'Create, inspect and repair the authority of a repository.',
      },
      { path: 'puni dash mcp', brief: 'Issue credentials for the WBS MCP server.' },
      {
        path: 'puni dash auth',
        brief: 'Get an agent token from auth by the device flow, and call a resource with it.',
      },
      {
        path: 'puni dash auth login',
        brief:
          "Ask auth, by the device flow, for an agent token bound to this machine's key, and store it.",
      },
      {
        path: 'puni dash auth call',
        brief: 'Call a tool of the resource the stored agent token is for, with a DPoP proof.',
      },
      { path: 'puni dash pool', brief: 'Store the keys of agent pools.' },
      {
        path: 'puni dash ui',
        brief: 'Add UI kit components, run browser tests and write the Design System.',
      },
      { path: 'puni dash ui add', brief: 'Add a shadcn component to the UI kit.' },
      { path: 'puni dash ui test-browser', brief: 'Run the browser tests of a project.' },
      {
        path: 'puni dash ui design-system',
        brief: 'Write the Design System tree Claude Design reads.',
      },
      {
        path: 'puni dash ui design-check',
        brief: "Check a canvas's artboards against the kit's design rules.",
      },
      { path: 'puni burokrat', brief: 'Judge: decide whether it was done right.' },
      { path: 'puni burokrat check', brief: 'Judge the repository against its rules.' },
      {
        path: 'puni burokrat principles',
        brief: 'List each rule of AGENTS.md with the repository rules that back it.',
      },
      {
        path: 'puni burokrat priorities',
        brief: 'List the test priorities, how to run each, and the smoke tests.',
      },
      { path: 'puni burokrat wiki', brief: 'Print the wiki map, and the terms of the glossary.' },
      {
        path: 'puni burokrat wiki map',
        brief: 'Print the map from a task to the file to read first.',
      },
      {
        path: 'puni burokrat wiki glossary',
        brief: 'Print a term of the glossary, or list every term.',
      },
      {
        path: 'puni burokrat repo',
        brief: 'Set up the repositories puni governs, and raise their rules pin.',
      },
      {
        path: 'puni burokrat repo init',
        brief: 'Create a governed repository here and its records repository beside it.',
      },
      {
        path: 'puni burokrat repo upgrade',
        brief: "Raise this repository's rules pin to the latest rules version, if it passes them.",
      },
      { path: 'puni burokrat adr', brief: 'File architecture decision records.' },
      {
        path: 'puni burokrat adr add',
        brief: 'File an architecture decision record in the records repository.',
      },
      { path: 'puni burokrat record', brief: 'List what the records repository holds.' },
      {
        path: 'puni burokrat record list',
        brief: 'List the records of a kind, or only its current ones.',
      },
      {
        path: 'puni burokrat record status',
        brief: "Give a record another status and move it to that status's directory.",
      },
      {
        path: 'puni burokrat record versions',
        brief: 'Print, by kind, the data schema names that filed records of every status hold.',
      },
      { path: 'puni burokrat change', brief: 'Archive finished changes.' },
      { path: 'puni burokrat skills', brief: "Manage PUNI's repository skills." },
      {
        path: 'puni burokrat skills install',
        brief:
          "Install the PUNI skills and route hooks: Claude Code's in this checkout, with its bundled skills off, and Codex's in your Codex home.",
      },
      {
        path: 'puni burokrat skills route',
        brief:
          'Print what the route hook tells a Claude Code or Codex session: load the puni skill first.',
      },
      {
        path: 'puni burokrat review',
        brief: 'Review evidence against criteria and file the scored findings.',
      },
      { path: 'puni burokrat review start', brief: 'Start a findings or assessment review.' },
      { path: 'puni burokrat review next', brief: 'Read the current review task.' },
      {
        path: 'puni burokrat review submit',
        brief: 'Submit the result of the current review task.',
      },
      {
        path: 'puni burokrat review file',
        brief: 'File and print the completed review by impact.',
      },
      {
        path: 'puni burokrat assess',
        brief: 'List assessment criteria maps and assess the cost of outcomes.',
      },
      {
        path: 'puni burokrat assess outcomes',
        brief: 'Say what the agent work of a period cost per accepted outcome.',
      },
      { path: 'puni burokrat assess templates', brief: 'List versioned assessment criteria maps.' },
      {
        path: 'puni workflow',
        brief: 'Run workflows: tasks across the roles, paused for agents.',
      },
      { path: 'puni workflow list', brief: 'List the workflows this puni can run.' },
      { path: 'puni workflow run', brief: 'Start a run of a workflow.' },
      { path: 'puni workflow next', brief: 'Continue a run as far as it can go.' },
      { path: 'puni workflow submit', brief: 'Give an agent task of a run its reply.' },
      { path: 'puni workflow sync', brief: 'Post what a run has done to its WBS work item.' },
      {
        path: 'puni workflow status',
        brief: "Report a run's tasks and attempts, changing nothing.",
      },
      {
        path: 'puni workflow cancel',
        brief: 'Cancel a run for good, and remove its worktree.',
      },
      {
        path: 'puni workflow describe',
        brief: 'Describe a workflow as data: its tasks and WBS steps.',
      },
      {
        path: 'puni workflow match',
        brief: "Match a workflow's steps to a WBS step manifest.",
      },
    ]);
  });
});

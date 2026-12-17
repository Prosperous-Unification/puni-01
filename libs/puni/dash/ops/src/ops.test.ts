import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import {
  closeAfterEach,
  fixtureRemotes,
  type PuniMemoryHost,
  createMemoryHost,
  type PuniMemoryTree,
  createRecordingTraceSender,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import type { PuniAttachedSessions } from '@puni-monorepo/shared-ports';
import { servicesNamespaceIn } from '@puni-monorepo/shared-test-services';
import { DiBag } from 'di-bag';
import type { PuniOpsNode } from './contract';
import { opsCommandBindings } from './group';
import { dashOpsModule } from './module';

const track = closeAfterEach();

const state = '/w/demo';
const inventory = '/w/demo-records/dash/ops/nodes.json';
const fix = 'fix: correct dash/ops/nodes.json as the message says';

const nodes = {
  nodes: [
    { name: 'alpha', ssh: 'alpha-alias', roles: ['k3s-server'] },
    { name: 'beta-2', ssh: 'beta.example', roles: [] },
  ],
};

function pair(inventoryText?: string): PuniMemoryTree {
  return {
    [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
    '/w/demo-records/AGENTS.md': '# records\n',
    ...(inventoryText === undefined ? {} : { [inventory]: inventoryText }),
  };
}

interface Run {
  readonly code: number;
  readonly stderr: string;
  readonly attached: readonly (readonly string[])[];
}

/**
 * Attached sessions with no tool on PATH: a k9s session through this module is refused at its tool
 * check, so any other use is a defect of the module and fails the case.
 */
function createToolessAttachedSessions(): PuniAttachedSessions & { readonly guarded: string[] } {
  const guarded: string[] = [];
  const unused = () => {
    throw new Error('a k9s session with no ssh on PATH used more than the guard and which');
  };
  return {
    guarded,
    guardSignals() {
      guarded.push('held');
      return {
        noted: () => undefined,
        whenNoted: new Promise<string>(() => undefined),
        release: () => {
          guarded.push('released');
        },
      };
    },
    which: () => undefined,
    startAttached: unused,
    temporaryBase: unused,
    makePrivateDirectory: unused,
    writePrivateFile: unused,
    removePrivateFile: unused,
    removeDirectory: unused,
    writeStdout: unused,
    writeStderr: unused,
  };
}

/** No command these cases run starts a shared service, so any use of this host is a fault. */
const unusedTestServiceHost = {
  releaseWithThisProcess: () => {
    throw new Error('these cases start no shared service, so they register no exit helper');
  },
  ask: () => Promise.reject(new Error('these cases start no shared service, so they ask none')),
};

function open(tree: PuniMemoryTree, attached: Readonly<Record<string, number>> = {}) {
  const host: PuniMemoryHost = createMemoryHost(tree, { attached });
  const attachedSessions = createToolessAttachedSessions();
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, dashOpsModule])
      .withServices({
        ...host.services,
        ambientEnvironment: () => ({ variables: () => ({}) }),
        hostConfiguration: () => ({ read: () => Promise.resolve(undefined) }),
        hostState: () => ({ directory: () => '/state/puni' }),
        workflowCatalog: () => ({ list: () => Promise.resolve([]) }),
        traceSender: () => createRecordingTraceSender(),
        attachedSessions: () => attachedSessions,
        testServiceHost: () => unusedTestServiceHost,
        testServicesNamespace: () => servicesNamespaceIn('/state/puni'),
      })
      .buildContainer(),
  );
  const tables = () => ({
    commands: opsCommandBindings,
    services: container.resolve('dashOpsServices'),
  });
  return {
    ssh: async (node: string, command: readonly string[] = [], cwd = state): Promise<Run> => {
      const { code, stderr } = await runTestCliCommand(
        tables(),
        'dash ops node ssh',
        { kind: 'dash ops node ssh', node, command },
        cwd,
      );
      return { code, stderr, attached: host.attachedRuns };
    },
    list: (inventory: 'records' | 'test-vms', json = false) =>
      runTestCliCommand(
        tables(),
        'dash ops node list',
        { kind: 'dash ops node list', inventory, json },
        state,
      ),
    k3s: async (args: readonly string[]): Promise<Run> => {
      const { code, stderr } = await runTestCliCommand(
        tables(),
        'dash ops k3s',
        { kind: 'dash ops k3s', args },
        state,
      );
      return { code, stderr, attached: host.attachedRuns };
    },
    k9s: async () => {
      const run = await runTestCliCommand(
        tables(),
        'dash ops k9s',
        { kind: 'dash ops k9s', readOnly: false, write: false, kubeconfigOnly: false },
        state,
      );
      return { ...run, guarded: attachedSessions.guarded };
    },
  };
}

const valid = JSON.stringify(nodes);

describe('[p20] ops node list', () => {
  const listed = JSON.stringify({
    nodes: [
      {
        name: 'm1plat1',
        ssh: 'm1plat1-alias',
        roles: ['k3s-server'],
        type: 'plat',
        puniManagedFrom: '2026-12-01T00:00:00Z',
      },
      { name: 'm2bast1', ssh: 'm2bast1-alias', roles: [], type: 'bast' },
      { name: 'alpha', ssh: 'alpha.example', roles: [] },
    ],
  });

  test("lists the records' nodes by name, type and release, and never an SSH alias", async () => {
    const run = await open(pair(listed)).list('records');
    expect(run).toEqual({
      code: 0,
      stdout:
        'm1plat1  plat  managed from 2026-12-01T00:00:00Z\nm2bast1  bast  not managed\nalpha    -     not managed\n',
      stderr: '',
    });
  });

  test('prints them as JSON when asked', async () => {
    const run = await open(pair(listed)).list('records', true);
    expect(JSON.parse(run.stdout)).toEqual({
      inventory: 'records',
      nodes: [
        { name: 'm1plat1', type: 'plat', puniManagedFrom: '2026-12-01T00:00:00Z' },
        { name: 'm2bast1', type: 'bast' },
        { name: 'alpha' },
      ],
    });
  });

  test('says no test VM is up when the test VMs have no inventory yet', async () => {
    expect(await open(pair(listed)).list('test-vms')).toEqual({
      code: 0,
      stdout: 'no test VM is up: puni dash ops vm up starts one\n',
      stderr: '',
    });
    expect(JSON.parse((await open(pair(listed)).list('test-vms', true)).stdout)).toEqual({
      inventory: 'test-vms',
      nodes: [],
    });
  });

  test("lists the test VMs' inventory, not the records', when asked", async () => {
    const vms = JSON.stringify({
      nodes: [{ name: 't9bast1', ssh: 't9bast1', roles: [], type: 'bast', test: true }],
    });
    const run = await open({
      ...pair(listed),
      '/home/puni/.cache/puni/test-vms/nodes.json': vms,
    }).list('test-vms');
    expect(run.stdout).toBe('t9bast1  bast  not managed\n');
  });

  test('a records repository with no inventory fails loudly, naming the file to add', async () => {
    const run = await open(pair()).list('records');
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('add dash/ops/nodes.json to the records repository');
  });

  test('an invalid alias is refused without echoing it, as it may hold an address', async () => {
    const run = await open(
      pair(JSON.stringify({ nodes: [{ name: 'a1', ssh: 'ops@192.0.2.7', roles: [] }] })),
    ).list('records');
    expect(run.code).toBe(1);
    expect(`${run.stdout}${run.stderr}`).not.toContain('192.0.2.7');
  });

  test('an inventory that is not valid fails loudly, naming the fix', async () => {
    const run = await open(pair('{')).list('records');
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(fix);
  });
});

describe('[p20] ops node ssh', () => {
  test('a node with no command is an interactive ssh to its alias, from a nested directory', async () => {
    expect(
      await open(pair(valid), { 'ssh alpha-alias': 0 }).ssh('alpha', [], `${state}/sub`),
    ).toEqual({
      code: 0,
      stderr: '',
      attached: [['ssh', 'alpha-alias']],
    });
  });

  test('a command is passed after --, each argument quoted', async () => {
    const vector = ['ssh', 'beta.example', '--', "'sh'", "'-c'", "'exit 7'"];
    expect(
      await open(pair(valid), { [vector.join(' ')]: 7 }).ssh('beta-2', ['sh', '-c', 'exit 7']),
    ).toEqual({
      code: 7,
      stderr: '',
      attached: [vector],
    });
  });

  test.each([0, 1, 127, 255])('the remote exit code %i is returned unchanged', async (exitCode) => {
    const vector = ['ssh', 'alpha-alias', '--', "'true'"];
    expect(
      (await open(pair(valid), { [vector.join(' ')]: exitCode }).ssh('alpha', ['true'])).code,
    ).toBe(exitCode);
  });

  test('an ssh that cannot start is one error line and exit 1', async () => {
    expect(await open(pair(valid)).ssh('alpha')).toEqual({
      code: 1,
      stderr: 'error: ssh could not start: ssh alpha-alias is not in the memory host\n',
      attached: [['ssh', 'alpha-alias']],
    });
  });

  test('an unknown node is refused with exit 2, listing the known names', async () => {
    expect(await open(pair(valid)).ssh('nope')).toEqual({
      code: 2,
      stderr: 'error: no node named nope; the nodes are alpha, beta-2\n',
      attached: [],
    });
    expect((await open(pair('{"nodes": []}')).ssh('nope')).stderr).toBe(
      'error: no node named nope; the inventory holds no nodes\n',
    );
  });
});

describe('[p20] the node inventory', () => {
  const node = (fields: Record<string, unknown>) =>
    JSON.stringify({ nodes: [{ name: 'alpha', ssh: 'alpha-alias', roles: [], ...fields }] });

  test.each([
    ['{ not json', /^is not valid JSON: /u],
    ['[]', 'is not a JSON object; expected {"nodes": [...]}'],
    ['{"nodes": [], "hosts": []}', 'the inventory has unknown keys hosts; it holds only nodes'],
    ['{}', 'nodes is missing; expected an array'],
    ['{"nodes": {}}', 'nodes is {}; expected an array'],
    ['{"nodes": ["alpha"]}', 'nodes[0] is "alpha"; expected an object'],
    [
      node({ address: 'x' }),
      'nodes[0] has unknown keys address; it holds only name, ssh, roles, type, test, puniManagedFrom, proxyRootReleased, memoryGiB',
    ],
    [
      node({ memoryGiB: '31' }),
      `nodes[0].memoryGiB is "31"; expected the server's memory in GiB, such as 31`,
    ],
    [
      node({ memoryGiB: 0 }),
      `nodes[0].memoryGiB is 0; expected the server's memory in GiB, such as 31`,
    ],
    [
      node({ name: 'm1plat1', type: 'apps' }),
      'nodes[0].type is "apps"; expected one of bast, plat, agent, agentproxy',
    ],
    [
      node({ name: 'm1plat1', type: 'bast' }),
      'nodes[0].type is bast, but the name m1plat1 says plat; a name repeats its type, as m1bast1 does',
    ],
    [
      node({ type: 'plat' }),
      'nodes[0].type is plat, but the name alpha says no type; a name repeats its type, as m1plat1 does',
    ],
    [node({ test: false }), 'nodes[0].test is false; expected true, or no test key'],
    [
      node({ puniManagedFrom: true }),
      'nodes[0].puniManagedFrom is true; expected a UTC time as YYYY-MM-DDTHH:MM:SSZ, such as 2026-12-13T09:00:00Z',
    ],
    [
      node({ puniManagedFrom: '2026-12-13' }),
      'nodes[0].puniManagedFrom is "2026-12-13"; expected a UTC time as YYYY-MM-DDTHH:MM:SSZ, such as 2026-12-13T09:00:00Z',
    ],
    [
      node({ puniManagedFrom: '2026-02-30T09:00:00Z' }),
      'nodes[0].puniManagedFrom is "2026-02-30T09:00:00Z"; expected a UTC time as YYYY-MM-DDTHH:MM:SSZ, such as 2026-12-13T09:00:00Z',
    ],
    [
      node({ proxyRootReleased: false }),
      'nodes[0].proxyRootReleased is false; expected true, or no proxyRootReleased key',
    ],
    [
      node({ proxyRootReleased: 1 }),
      'nodes[0].proxyRootReleased is 1; expected true, or no proxyRootReleased key',
    ],
    [
      node({ name: undefined }),
      'nodes[0].name is missing; expected lower-case letters, digits and hyphens, starting with a letter or digit',
    ],
    [
      node({ name: 'Alpha' }),
      'nodes[0].name is "Alpha"; expected lower-case letters, digits and hyphens, starting with a letter or digit',
    ],
    [
      node({ name: '-alpha' }),
      'nodes[0].name is "-alpha"; expected lower-case letters, digits and hyphens, starting with a letter or digit',
    ],
    [
      node({ ssh: '-oProxyCommand=x' }),
      'nodes[0].ssh is not an alias from your SSH configuration: letters, digits, dots, underscores and hyphens, not starting with -',
    ],
    [
      node({ ssh: 'alpha alias' }),
      'nodes[0].ssh is not an alias from your SSH configuration: letters, digits, dots, underscores and hyphens, not starting with -',
    ],
    [
      node({ ssh: 'real#@decoy' }),
      `nodes[0].ssh is not an alias from your SSH configuration: letters, digits, dots, underscores and hyphens, not starting with -`,
    ],
    [
      node({ ssh: 'ops@alpha' }),
      'nodes[0].ssh is not an alias from your SSH configuration: letters, digits, dots, underscores and hyphens, not starting with -',
    ],
    [
      node({ ssh: 22 }),
      'nodes[0].ssh is not an alias from your SSH configuration: letters, digits, dots, underscores and hyphens, not starting with -',
    ],
    [
      node({ roles: 'k3s-server' }),
      'nodes[0].roles is "k3s-server"; expected an array of roles, possibly empty',
    ],
    [
      node({ roles: ['K3s'] }),
      'nodes[0].roles[0] is "K3s"; expected a role: words of lower-case letters and digits joined by single hyphens',
    ],
    [node({ roles: ['web', 'web'] }), 'nodes[0].roles repeats web; each role appears once'],
    [
      JSON.stringify({ nodes: [nodes.nodes[0], nodes.nodes[0]] }),
      'nodes[1].name alpha repeats nodes[0].name; every name is unique',
    ],
  ] as const)('%s is async defective: %s', async (text, problem) => {
    const run = await open(pair(text)).ssh('alpha');
    expect([run.code, run.attached]).toEqual([1, []]);
    const prefix = `error: ${inventory} `;
    expect(run.stderr.startsWith(prefix) && run.stderr.endsWith(`; ${fix}\n`)).toBe(true);
    const said = run.stderr.slice(prefix.length, -`; ${fix}\n`.length);
    if (typeof problem === 'string') expect(said).toBe(problem);
    else expect(said).toMatch(problem);
  });

  test('a node may give its type, which its name repeats, and say it is a test machine', async () => {
    const typed = JSON.stringify({
      nodes: [{ name: 'm1plat1', ssh: 'plat-alias', roles: [], type: 'plat', test: true }],
    });
    expect(await open(pair(typed), { 'ssh plat-alias': 0 }).ssh('m1plat1')).toEqual({
      code: 0,
      stderr: '',
      attached: [['ssh', 'plat-alias']],
    });
  });

  test('a missing inventory is one error line saying how to add it, exit 1', async () => {
    expect(await open(pair()).ssh('alpha')).toEqual({
      code: 1,
      stderr: `error: ${inventory} is missing; fix: add dash/ops/nodes.json to the records repository: {"nodes": [{"name": "<node>", "ssh": "<alias from your SSH configuration>", "roles": ["k3s-server"]}]}\n`,
      attached: [],
    });
  });

  test('an inventory that cannot be read is one error line naming it, exit 1', async () => {
    expect(await open({ ...pair(), [inventory]: { directory: true } }).ssh('alpha')).toEqual({
      code: 1,
      stderr: `error: cannot read dash/ops/nodes.json: EISDIR: ${inventory}\n`,
      attached: [],
    });
  });

  test('a missing records checkout is one error line saying where to clone it, exit 1', async () => {
    const run = await open({
      [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
    }).ssh('alpha');
    expect(run).toEqual({
      code: 1,
      stderr:
        'error: the system-records repository is not checked out at /w/demo-records; clone https://github.com/acme/demo-records there; fix: clone it: git clone https://github.com/acme/demo-records /w/demo-records\n',
      attached: [],
    });
  });

  test('no puni.json is one error line, exit 1', async () => {
    const run = await open({}).ssh('alpha', [], '/w');
    expect([run.code, run.attached]).toEqual([1, []]);
    expect(run.stderr).toStartWith('error: no puni.json in /w ');
  });
});

test('[p20] the label ci is refused on a type whose playbook lacks ci_host', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { ciHostRefusal, ciHostRefusalAt } = await import('./node-inventory.resource');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { playbookRoles } = await import('./verify-inputs');
  const playbooks = new URL('../../../../../infra/ansible/playbooks/', import.meta.url);
  const rolesAtMain = (type: string) =>
    playbookRoles(readFileSync(new URL(`${type}.yml`, playbooks), 'utf8'));
  const holding = (name: string, type?: 'plat' | 'agent') =>
    ({ name, ssh: 'h', roles: ['ci'], ...(type === undefined ? {} : { type }) }) as const;
  // Every type's playbook makes CI's disk, so CI may move to a server of any type.
  for (const type of ['bast', 'plat', 'agent', 'agentproxy']) {
    expect([type, ciHostRefusal([holding(`m1${type}1`)], rolesAtMain)]).toEqual([type, undefined]);
  }
  const without = (type: string) =>
    type === 'agent' ? ['guard', 'base', 'agent_host'] : rolesAtMain(type);
  expect(
    ciHostRefusal([holding('m1plat1', 'plat'), { ...holding('m1agent1'), roles: [] }], without),
  ).toBe(undefined);
  expect(ciHostRefusal([holding('m1agent1', 'agent')], without)).toBe(
    "gives m1agent1 the label ci, but infra/ansible/playbooks/agent.yml runs no role ci_host, which makes CI's disk there; add the role to that playbook, or give the label to a server of another type",
  );
  expect(ciHostRefusal([holding('m1agent1')], () => undefined)).toContain(
    'gives m1agent1 the label ci, but infra/ansible/playbooks/agent.yml runs no role ci_host',
  );
  // At a commit, from its own files; a commit from before ci_host has no disk to make.
  const agentWithout = '- hosts: agent\n  roles: [guard, base]\n';
  const gitOf =
    (files: Readonly<Record<string, string>>) =>
    (...args: string[]) => {
      const [command = '', , , , path = ''] = args;
      if (command === 'ls-tree') {
        return Object.keys(files).some((file) => file.startsWith(path)) ? `${path}\n` : '';
      }
      return files[(args[1] ?? '').replace(/^c1:/u, '')] ?? '';
    };
  const older = gitOf({ 'infra/ansible/playbooks/agent.yml': agentWithout });
  expect(ciHostRefusalAt([holding('m1agent1', 'agent')], older, 'c1')).toBe(undefined);
  const newer = gitOf({
    'infra/ansible/playbooks/agent.yml': agentWithout,
    'infra/ansible/roles/ci_host/tasks/main.yml': '',
  });
  expect(ciHostRefusalAt([holding('m1agent1', 'agent')], newer, 'c1')).toContain(
    'infra/ansible/playbooks/agent.yml runs no role ci_host',
  );
  expect(ciHostRefusal([holding('builder')], rolesAtMain)).toBe(
    "gives builder the label ci, but no type, so no playbook would make CI's disk there with the role ci_host; give it its type",
  );
});

test('[p20] the inventory refuses an unknown word, a label on two servers and shares beyond the memory of a server', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { clusterPlacementOf, readPlacementFile } = await import('./placement');
  const refuse = (problem: string): never => {
    throw new Error(problem);
  };
  const placement = readPlacementFile(
    readFileSync(new URL('../../../../../infra/cluster/placement.json', import.meta.url), 'utf8'),
    refuse,
  );
  const plat = { name: 'm1plat1', ssh: 'p', type: 'plat', memoryGiB: 31 } as const;
  const agent = { name: 'm1agent1', ssh: 'a', type: 'agent', memoryGiB: 16 } as const;
  const placed = (...servers: readonly PuniOpsNode[]) => {
    try {
      return clusterPlacementOf(servers, placement, refuse);
    } catch (error) {
      return String(error);
    }
  };
  const every = ['delivery', 'ci', 'prod', 'stag', 'dev0'];
  // The platform server holds every label today; a label no server holds is allowed.
  expect(placed({ ...plat, roles: ['k3s-server', ...every] }, { ...agent, roles: [] })).toEqual({
    ...{ prefix: 'puni.dev/capability-', value: 'true', namespaceLabel: 'puni.dev/placement' },
    labels: every,
    nodes: { m1plat1: every },
  });
  expect(placed({ ...plat, roles: ['k3s-server', 'prod'] })).toMatchObject({
    nodes: { m1plat1: ['prod'] },
  });
  expect(placed({ ...plat, roles: ['k3s-server', 'web'] })).toBe(
    'Error: gives m1plat1 the role web, which is none; a server may hold k3s-server, bastion, delivery, ci, prod, stag, dev0',
  );
  expect(placed({ ...plat, roles: ['k3s-server', 'ingress'] })).toContain(
    'the role ingress, which is none',
  );
  expect(
    placed({ ...plat, roles: ['k3s-server', 'ci'] }, { ...agent, roles: ['k3s-server', 'ci'] }),
  ).toBe('Error: gives k3s-server to m1plat1, m1agent1; the cluster has one k3s server');
  expect(placed({ ...plat, roles: ['k3s-server', 'ci'] }, { ...agent, roles: ['ci'] })).toBe(
    'Error: gives the placement label ci to m1plat1, m1agent1; a label goes on one server, or on none',
  );
  expect(placed({ ...plat, roles: ['k3s-server'] }, { ...agent, roles: ['ci'] })).toBe(
    'Error: gives m1agent1 the placement labels ci, but it is no server of the cluster: only the holder of k3s-server is',
  );
  expect(placed({ ...plat, memoryGiB: undefined, roles: ['k3s-server', 'prod'] })).toBe(
    'Error: gives m1plat1 the placement labels prod and no memoryGiB; a server with a placement label names its memory in GiB, which their shares may not exceed',
  );
  expect(placed({ ...plat, memoryGiB: 20, roles: ['k3s-server', ...every] })).toBe(
    'Error: gives m1plat1 the placement labels delivery, ci, prod, stag, dev0, whose shares take 27 GiB of memory, more than its 20 GiB',
  );
});

describe('[p20] ops k3s', () => {
  test('runs k3s kubectl with the arguments on the k3s server, quoted', async () => {
    const vector = [
      'ssh',
      'alpha-alias',
      '--',
      "'k3s'",
      "'kubectl'",
      "'get'",
      "'pods'",
      "'-n'",
      "'kube-system'",
    ];
    expect(
      await open(pair(valid), { [vector.join(' ')]: 0 }).k3s(['get', 'pods', '-n', 'kube-system']),
    ).toEqual({
      code: 0,
      stderr: '',
      attached: [vector],
    });
  });

  test.each([
    [[], 'no node'],
    [['alpha', 'beta-2'], '2 nodes (alpha, beta-2)'],
  ] as const)('servers %async j: one error line and exit 1', async (servers, holders) => {
    const text = JSON.stringify({
      nodes: nodes.nodes.map((entry) => ({
        ...entry,
        roles: (servers as readonly string[]).includes(entry.name) ? ['k3s-server'] : [],
      })),
    });
    expect(await open(pair(text)).k3s(['get', 'nodes'])).toEqual({
      code: 1,
      stderr: `error: ${inventory} gives the role k3s-server to ${holders}; exactly one node must hold it; fix: give the role k3s-server to exactly one node in dash/ops/nodes.json\n`,
      attached: [],
    });
  });
});

describe('[p20] ops k9s', () => {
  test('is served by the module, through its session, and refused while ssh is missing', async () => {
    expect(await open(pair(valid)).k9s()).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: ssh is not on PATH: install the OpenSSH client from the system package manager (openssh-client on Debian and Ubuntu)\n',
      guarded: ['held', 'released'],
    });
  });
});

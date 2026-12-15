import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const role = new URL('../infra/ansible/roles/k3s_server/', import.meta.url).pathname;
const prefix = 'puni.dev/capability-';

/** Calls one function of the role's label module with `args`, by the Python that runs it on a node. */
function callModule(name: string, ...args: readonly unknown[]): unknown {
  const python = Bun.which('python3');
  if (python === null)
    throw new Error('this test runs the module with python3, and none is on PATH');
  const child = Bun.spawnSync([
    ...[python, '-I', '-B', '-c'],
    [
      'import importlib.util, json, sys',
      'spec = importlib.util.spec_from_file_location("puni_node_labels", sys.argv[1])',
      'module = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(module)',
      'print(json.dumps(getattr(module, sys.argv[2])(*json.loads(sys.argv[3]))))',
    ].join('\n'),
    `${role}library/puni_node_labels.py`,
    name,
    JSON.stringify(args),
  ]);
  if (child.exitCode !== 0) {
    throw new Error(`${name} failed: ${child.stderr.toString().trim().split('\n').at(-1) ?? ''}`);
  }
  return JSON.parse(child.stdout.toString()) as unknown;
}

const readYaml = (path: string) => parse(readFileSync(`${role}${path}`, 'utf8')) as unknown;

test('[p20] the k3s server sets the placement labels it is given and no other', () => {
  const foreign = {
    'kubernetes.io/hostname': 'm1plat1',
    'node-role.kubernetes.io/control-plane': 'true',
    'puni.dev/other': 'kept',
  };
  const current = {
    m1plat1: { ...foreign, [`${prefix}prod`]: 'true', [`${prefix}old`]: 'true' },
    m1agent1: { [`${prefix}ci`]: 'false' },
    m1agent2: { [`${prefix}stag`]: 'true', 'puni.dev/other': 'kept' },
  };
  const wanted = { m1plat1: ['prod', 'delivery', 'ingress'], m1agent1: ['ci'] };
  const changes = callModule('label_changes', current, wanted, prefix, 'true');
  // Only labels with the prefix change: a wrong value is set again, and a server with no line holds none.
  expect(changes).toEqual({
    m1agent1: { add: { [`${prefix}ci`]: 'true' }, remove: [] },
    m1agent2: { add: {}, remove: [`${prefix}stag`] },
    m1plat1: {
      add: { [`${prefix}delivery`]: 'true', [`${prefix}ingress`]: 'true' },
      remove: [`${prefix}old`],
    },
  });
  expect(
    callModule(
      'label_changes',
      { m1plat1: current.m1plat1 },
      { m1plat1: ['prod', 'old'] },
      prefix,
      'true',
    ),
  ).toEqual({});
  expect(
    callModule('label_arguments', 'm1agent2', {
      add: { [`${prefix}ci`]: 'true' },
      remove: [`${prefix}stag`],
    }),
  ).toEqual(['label', 'node', 'm1agent2', '--overwrite', `${prefix}ci=true`, `${prefix}stag-`]);
  expect(callModule('missing_nodes', current, { m1plat1: [], m1agent9: ['ci'] })).toEqual([
    'm1agent9',
  ]);

  // A label alone moves nothing: the pods on the server that lost it, and only those, start again.
  const pod = (name: string, node: string, selector: Record<string, string> | null) => ({
    metadata: { namespace: 'delivery', name },
    spec: { nodeName: node, ...(selector === null ? {} : { nodeSelector: selector }) },
  });
  const pods = [
    pod('stag-app', 'm1agent2', { [`${prefix}stag`]: 'true' }),
    pod('prod-app', 'm1plat1', { [`${prefix}prod`]: 'true' }),
    pod('coredns', 'm1agent2', null),
    pod('stag-elsewhere', 'm1plat1', { [`${prefix}stag`]: 'true' }),
  ];
  expect(callModule('pods_to_restart', changes, pods)).toEqual(['delivery/stag-app']);

  // An environment's label stays on a server that holds a claim of it.
  const namespaces = [
    { metadata: { name: 'app-stag', labels: { 'puni.dev/placement': 'stag' } } },
    { metadata: { name: 'app-prod', labels: { 'puni.dev/placement': 'prod' } } },
  ];
  const claim = (namespace: string, node: string) => ({
    metadata: {
      namespace,
      name: 'data',
      annotations: { 'volume.kubernetes.io/selected-node': node },
    },
  });
  expect(
    callModule(
      'held_claims',
      changes,
      namespaces,
      [claim('app-stag', 'm1agent2'), claim('app-prod', 'm1plat1')],
      prefix,
      'puni.dev/placement',
    ),
  ).toEqual([['m1agent2', `${prefix}stag`, 'app-stag/data']]);

  // The labels come from puni alone: a role constant, which a vars file may not set, takes them from
  // puni_placement on a real node and from the test vars only on a test VM, which a real node refuses.
  const constants = readYaml('vars/main.yml') as Record<string, unknown>;
  expect(String(constants['k3s_server_placement_nodes']).trim()).toBe(
    '{{ {inventory_hostname: k3s_server_test_labels} if puni_test_machine else puni_placement.nodes }}',
  );
  expect(readYaml('defaults/main.yml')).toMatchObject({ k3s_server_test_labels: [] });
  expect(readYaml('defaults/main.yml')).not.toHaveProperty('k3s_server_placement_nodes');
  const inputs = readYaml('tasks/placement-inputs.yml') as readonly {
    readonly 'ansible.builtin.assert'?: { readonly that: unknown };
  }[];
  expect(inputs.flatMap((task) => task['ansible.builtin.assert']?.that ?? [])).toContain(
    'puni_test_machine or k3s_server_test_labels | length == 0',
  );
});

const readAnsible = (path: string) =>
  readFileSync(new URL(`../infra/ansible/${path}`, import.meta.url), 'utf8');

interface RoleTask {
  readonly 'ansible.builtin.include_tasks'?: string;
  readonly 'ansible.builtin.template'?: { readonly dest: string };
  readonly 'ansible.builtin.systemd_service'?: { readonly name: string };
}

interface CaseFile {
  readonly cases: readonly {
    readonly id: string;
    readonly leaf: string;
    readonly probe: { readonly argv?: readonly string[] };
    readonly expect: { readonly stdout?: readonly string[]; readonly excludes?: readonly string[] };
    readonly break?: string;
  }[];
}

/** What `k3s secrets-encrypt status` prints of a server with one key. */
const statusText = (said: { enabled: string; stage: string; active: string; key: string }) =>
  `Encryption Status: ${said.enabled}
Current Rotation Stage: ${said.stage}
Server Encryption Hashes: All hashes match

Active  Key Type  Name
------  --------  ----
 ${said.active}      AES-CBC   ${said.key}

`;

test('[p20] the k3s server encrypts Secrets in its datastore', () => {
  expect(readAnsible('roles/k3s_server/templates/config.yaml.j2')).toMatch(
    /^secrets-encryption: true$/mu,
  );

  // A cluster that began without encryption keeps its Secrets in plain text if k3s starts with the
  // setting before the role has prepared it, and the running server is what encrypts them.
  const tasks = parse(readAnsible('roles/k3s_server/tasks/main.yml')) as readonly RoleTask[];
  const prepared = tasks.findIndex(
    (task) => task['ansible.builtin.include_tasks'] === 'prepare-encryption.yml',
  );
  const set = tasks.findIndex(
    (task) => task['ansible.builtin.template']?.dest === '/etc/rancher/k3s/config.yaml',
  );
  const started = tasks.findIndex(
    (task) => task['ansible.builtin.systemd_service']?.name === 'k3s',
  );
  const encrypted = tasks.findIndex(
    (task) => task['ansible.builtin.include_tasks'] === 'encrypt-secrets.yml',
  );
  expect(prepared).toBeGreaterThanOrEqual(0);
  expect([prepared, set, started, encrypted]).toEqual(
    [prepared, set, started, encrypted].toSorted((one, other) => one - other),
  );

  const { cases } = parse(readAnsible('tests/plat/cases.yml')) as CaseFile;
  const judged = cases.find((one) => one.id === 'plat.k3s.secrets-encrypted');
  expect(judged).toMatchObject({
    leaf: 'delivery:020.1',
    probe: { argv: ['/usr/local/bin/k3s', 'secrets-encrypt', 'status'] },
    break: '/usr/local/bin/k3s secrets-encrypt disable',
  });
  const passes = (text: string) =>
    (judged?.expect.stdout ?? []).every((pattern) => new RegExp(pattern, 'mu').test(text)) &&
    !(judged?.expect.excludes ?? []).some((pattern) => new RegExp(pattern, 'mu').test(text));
  const began = { enabled: 'Enabled', stage: 'start', active: '*', key: 'aescbckey' };
  const rotated = { ...began, stage: 'reencrypt_finished', key: 'aescbckey-2026-12-14T19:06:33Z' };
  expect(passes(statusText(began))).toBe(true);
  expect(passes(statusText(rotated))).toBe(true);
  expect(passes(statusText({ ...rotated, enabled: 'Disabled', active: ' ' }))).toBe(false);
  expect(passes(statusText({ ...rotated, stage: 'reencrypt_active' }))).toBe(false);
  expect(passes(statusText({ ...rotated, stage: 'start' }))).toBe(false);
  expect(passes(`${statusText(rotated).trimEnd()}\n        AES-CBC   aescbckey\n`)).toBe(false);
  expect(passes('Encryption Status: Disabled, no configuration file found\n')).toBe(false);
});

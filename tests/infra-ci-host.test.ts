import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { parse, parseAllDocuments } from 'yaml';

const ansible = new URL('../infra/ansible/', import.meta.url).pathname;
const role = `${ansible}roles/ci_host/`;
const cluster = new URL('../infra/cluster/', import.meta.url).pathname;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const fieldOf = (value: unknown, key: string): unknown =>
  isFields(value) ? value[key] : undefined;

const readYaml = (path: string): unknown => parse(readFileSync(path, 'utf8'), { version: '1.1' });

/** The keys of a task that are not its module. */
const taskKeys = new Set(['name', 'when', 'register', 'vars', 'changed_when', 'loop']);

/** The tasks of `tasks`, those of each block and its rescue among them, each with its module's name. */
function flatten(tasks: unknown): { readonly module: string; readonly task: Fields }[] {
  return listOf(tasks).flatMap((task) => {
    if (!isFields(task)) return [];
    if ('block' in task) return [...flatten(task['block']), ...flatten(task['rescue'])];
    const module = Object.keys(task).find((key) => !taskKeys.has(key)) ?? '';
    return [{ module, task }];
  });
}

const tasksOf = (file: string) => flatten(readYaml(`${role}tasks/${file}`));

/** The roles a play runs, by name: those it lists, and those its tasks include. */
const rolesOf = (play: unknown): string[] => {
  const fields = isFields(play) ? play : {};
  const listed = listOf(fields['roles']).map((entry) =>
    String(isFields(entry) ? entry['role'] : entry),
  );
  const included = ['pre_tasks', 'tasks', 'post_tasks']
    .flatMap((part) => flatten(fields[part]))
    .filter(({ module }) => module === 'ansible.builtin.include_role')
    .map(({ task }) => String(fieldOf(task['ansible.builtin.include_role'], 'name')));
  return [...listed, ...included];
};

/** The paths a task names, as templates: a file's, a mount's and the image a command creates. */
function pathsOf(task: Fields, module: string): string[] {
  const args = task[module];
  if (!isFields(args)) return [];
  return ['path', 'dest', 'creates']
    .map((key) => args[key])
    .filter((value): value is string => typeof value === 'string');
}

test('[p20] the playbook of every type has ci_host, which acts only with the label ci', () => {
  const playbooks = readdirSync(`${ansible}playbooks`).filter((file) => file.endsWith('.yml'));
  expect(playbooks.sort()).toEqual(['agent.yml', 'agentproxy.yml', 'bast.yml', 'plat.yml']);
  for (const playbook of playbooks) {
    const roles = listOf(readYaml(`${ansible}playbooks/${playbook}`)).flatMap(rolesOf);
    expect([playbook, roles.includes('ci_host')]).toEqual([playbook, true]);
  }
  // On plat after k3s_server, which takes the label off first and refuses to while a claim remains.
  const plat = listOf(readYaml(`${ansible}playbooks/plat.yml`)).flatMap(rolesOf);
  expect(plat.indexOf('ci_host')).toBeGreaterThan(plat.indexOf('k3s_server'));

  const constants = readYaml(`${role}vars/main.yml`) as Fields;
  const shares = (JSON.parse(readFileSync(`${cluster}placement.json`, 'utf8')) as Fields)['shares'];
  expect(constants['ci_host_label']).toBe('ci');
  expect(Object.keys(isFields(shares) ? shares : {})).toContain('ci');

  // main.yml checks its inputs, then makes the disk with the label and takes it away without.
  const main = tasksOf('main.yml');
  expect(main.map(({ module }) => module)).toEqual([
    'ansible.builtin.assert',
    'ansible.builtin.assert',
    'ansible.builtin.include_tasks',
    'ansible.builtin.include_tasks',
  ]);
  expect(main.slice(2).map(({ task, module }) => [task[module], task['when']])).toEqual([
    ['present.yml', 'ci_host_labelled | bool'],
    ['absent.yml', 'not (ci_host_labelled | bool)'],
  ]);

  // Without the label every task takes away, and only what present.yml made, all of it.
  const disk = '{{ ci_host_disk_path }}';
  const image = '{{ ci_host_disk_image }}';
  const unit = '/etc/systemd/system/{{ ci_host_disk_unit }}';
  const startsAtBoot = '/etc/systemd/system/multi-user.target.wants/{{ ci_host_disk_unit }}';
  const directIo = '{{ ci_host_disk_direct_io }}';
  const absent = tasksOf('absent.yml');
  for (const { task, module } of absent) {
    const args = task[module];
    expect([module, isFields(args) ? args['state'] : undefined]).toEqual([module, 'absent']);
  }
  const removed = absent.flatMap(({ task, module }) => pathsOf(task, module));
  expect([...new Set(removed)].sort()).toEqual([disk, image, unit, startsAtBoot, directIo].sort());
  const made = tasksOf('present.yml').flatMap(({ task, module }) => pathsOf(task, module));
  expect(made.length).toBeGreaterThan(0);
  for (const path of made) {
    const within = [disk, image, unit, directIo].includes(path) || path.startsWith(`${disk}/`);
    expect([path, within]).toEqual([path, true]);
  }
});

test("[p20] CI's storage class makes each claim on the disk ci_host mounts, and only once it is mounted", () => {
  const constants = readYaml(`${role}vars/main.yml`) as Fields;
  const objects = parseAllDocuments(readFileSync(`${cluster}platform/ci/storage.yaml`, 'utf8')).map(
    (document) => document.toJS() as unknown,
  );
  const settings = objects.find((object) => isFields(object) && object['kind'] === 'ConfigMap') as
    Fields | undefined;
  const held = isFields(settings?.['data']) ? settings['data'] : {};
  const config = JSON.parse(String(held['config.json'])) as { nodePathMap: { paths: string[] }[] };
  expect(config.nodePathMap.flatMap(({ paths }) => paths)).toEqual([
    String(constants['ci_host_disk_path']),
  ]);
  expect(String(held['setup'])).toContain(`/${String(constants['ci_host_disk_marker'])}" ]`);
});

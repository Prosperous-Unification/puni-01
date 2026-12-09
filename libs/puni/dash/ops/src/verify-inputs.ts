import { parse } from 'yaml';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { inventoryLists } from './verify-report';
import type { PuniCaseFile } from './verify-cases';

/**
 * The roles a type's playbook runs, in its order: those under `roles:`, and each an
 * `include_role` or `import_role` names, a `{{ item }}` name standing for each of its loop's.
 */
export function playbookRoles(text: string): readonly string[] {
  const found: string[] = [];
  const add = (name: unknown) => {
    if (typeof name === 'string' && !found.includes(name)) found.push(name);
  };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry);
      return;
    }
    if (!isRecord(value)) return;
    const roles = value['roles'];
    if (Array.isArray(roles)) {
      for (const role of roles) add(isRecord(role) ? (role['role'] ?? role['name']) : role);
    }
    for (const module of [
      'ansible.builtin.include_role',
      'ansible.builtin.import_role',
      'include_role',
      'import_role',
    ]) {
      const args = value[module];
      if (!isRecord(args)) continue;
      const name = args['name'];
      const loop = value['loop'];
      if (typeof name === 'string' && /^\{\{\s*item\s*\}\}$/u.test(name) && Array.isArray(loop)) {
        for (const each of loop) add(each);
      } else {
        add(name);
      }
    }
    for (const entry of Object.values(value)) walk(entry);
  };
  walk(parse(text, { version: '1.1' }));
  return found;
}

/** The first play's own `vars`, their templates kept for the verify play to fill. */
export function playbookVars(text: string): Readonly<Record<string, unknown>> {
  const parsed: unknown = parse(text, { version: '1.1' });
  const play: unknown = Array.isArray(parsed) ? (parsed as readonly unknown[])[0] : undefined;
  return isRecord(play) && isRecord(play['vars']) ? play['vars'] : {};
}

/**
 * The verify play's extra vars: the case file's cases and lists, templates kept, and the files
 * that fill them as the type's play would: its roles' defaults, its own vars, its roles'
 * constants. Paths are as the controller sees the tree, under /work.
 */
export function verifyExtraVars(
  file: PuniCaseFile,
  roleFiles: { readonly defaults: readonly string[]; readonly vars: readonly string[] },
  playVarsFile: string,
): Readonly<Record<string, unknown>> {
  const { inventory } = file;
  const lists: Readonly<Record<(typeof inventoryLists)[number], unknown>> = {
    listening: inventory.listening,
    services: inventory.services,
    users: inventory.users,
    authorized_keys: inventory.authorizedKeys,
    nft_tables: inventory.nftTables,
    packages: inventory.packages,
  };
  return {
    verify_cases: file.cases.map(({ id, probe, expect }) => ({ id, probe, expect })),
    verify_inventory: Object.fromEntries(inventoryLists.map((list) => [list, lists[list]])),
    verify_role_files: roleFiles,
    verify_play_vars_file: playVarsFile,
    verify_sandbox: verifySandbox,
  };
}

/**
 * The transient unit a case's own command or port probe runs in: no file system write, no
 * capability but reading, no local socket (no container runtime, D-Bus or systemd's own) and its
 * own PID namespace, so it can signal no process of the node. Given to the play as an extra var,
 * which no var the play or a vars file sets can override.
 */
export const verifySandbox: readonly string[] = [
  'systemd-run',
  '--quiet',
  '--wait',
  '--pipe',
  '--collect',
  '--service-type=exec',
  // A case's argv reaches it as written: systemd would fill ${NAME} from its environment.
  '--expand-environment=no',
  '--property=ProtectSystem=strict',
  '--property=ProtectHome=read-only',
  '--property=PrivateTmp=yes',
  '--property=PrivatePIDs=yes',
  // Its own /dev and IPC: no device, and no write to the node's shared memory.
  '--property=PrivateDevices=yes',
  '--property=PrivateIPC=yes',
  // PrivateDevices keeps the node's /dev/shm, writable: a tmpfs of its own in its place.
  '--property=TemporaryFileSystem=/dev/shm',
  '--property=NoNewPrivileges=yes',
  '--property=ProtectKernelTunables=yes',
  '--property=ProtectKernelModules=yes',
  '--property=ProtectControlGroups=yes',
  '--property=CapabilityBoundingSet=CAP_DAC_READ_SEARCH',
  '--property=RestrictAddressFamilies=AF_INET AF_INET6 AF_NETLINK',
  '--property=RestrictNamespaces=yes',
  '--property=RestrictSUIDSGID=yes',
  '--property=ProtectClock=yes',
  '--property=ProtectHostname=yes',
  '--property=ProtectKernelLogs=yes',
];

/**
 * The environment the verify play runs with: traced, as converge is, but with no task's result in
 * a span, where a resolved list (keys, addresses) would leave puni's private files.
 */
export function verifyPlayEnv(endpoint: string): Readonly<Record<string, string>> {
  return {
    ANSIBLE_STDOUT_CALLBACK: 'ansible.posix.json',
    PUNI_ANSIBLE_TRACING: 'true',
    ANSIBLE_OPENTELEMETRY_DISABLE_LOGS: 'true',
    ANSIBLE_OPENTELEMETRY_DISABLE_ATTRIBUTES_IN_LOGS: 'true',
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
    OTEL_SERVICE_NAME: 'puni-verify',
  };
}

/**
 * The commands the verify play may run outside the sandbox, by their first words: each reads.
 * `ss` only as the listening list runs it, since `ss --kill` closes sockets.
 */
const readingCommands: readonly (readonly string[])[] = [
  ['systemctl', 'show'],
  ['systemctl', 'list-unit-files'],
  ['systemctl', 'list-units'],
  ['/usr/sbin/sshd', '-T'],
  ['nft', 'list'],
  ['dpkg-query', '--show'],
  ['apt-mark', 'showmanual'],
  ['ss', '--no-header', '--tcp', '--udp', '--listening', '--numeric', '--processes'],
];

/**
 * Why a command task's argv may change the node, or undefined: a literal list whose first words
 * are a {@link readingCommands} entry (`ss` exactly), or a template that starts with the sandbox
 * and sets none of its properties.
 */
function commandProblem(called: string, args: unknown): string | undefined {
  const argv = isRecord(args) ? args['argv'] : undefined;
  if (Array.isArray(argv)) {
    const words = argv.map(String);
    const known = readingCommands.find((prefix) => prefix.every((word, at) => words[at] === word));
    if (known === undefined) {
      return `the task "${called}" runs ${words.slice(0, 2).join(' ')}, which is not a reading command`;
    }
    if (known[0] === 'ss' && words.length !== known.length) {
      return `the task "${called}" runs ss with more than the listening list's flags`;
    }
    return undefined;
  }
  if (typeof argv === 'string' && /^\{\{\s*verify_sandbox\s*\+/u.test(argv)) {
    return /--property|(?:^|[\s'"[])-p\b/u.test(argv)
      ? `the task "${called}" sets a property of the sandbox`
      : undefined;
  }
  return `the task "${called}" runs no argv list of a reading command and no sandboxed one`;
}

/**
 * The only modules the verify play may run: each reads, and the command module only with
 * changed_when: false and a reading argv (see `commandProblem`).
 */
const readOnlyModules: readonly string[] = [
  'ansible.builtin.include_vars',
  'ansible.builtin.setup',
  'ansible.builtin.debug',
  'ansible.builtin.set_fact',
  'ansible.builtin.stat',
  'ansible.builtin.slurp',
  'ansible.builtin.getent',
  'ansible.builtin.command',
];

/** The keywords a verify task may carry beside its one module. */
const taskKeywords: ReadonlySet<string> = new Set([
  'name',
  'loop',
  'loop_control',
  'vars',
  'register',
  'when',
  'become',
  'changed_when',
  'failed_when',
  'ignore_errors',
  'no_log',
]);

/** The keys a verify play may have: no roles, handlers or tasks outside `tasks`. */
const playKeys: ReadonlySet<string> = new Set([
  'name',
  'hosts',
  'become',
  'gather_facts',
  'gather_subset',
  'vars',
  'tasks',
]);

/**
 * Why a commit's verify play could change a node, or undefined when it only reads: each play holds
 * tasks alone, each task runs one module of {@link readOnlyModules}, and each command task says
 * `changed_when: false`. Verify runs the play in normal mode, so it refuses any other.
 */
export function verifyPlayProblem(text: string): string | undefined {
  const parsed: unknown = parse(text, { version: '1.1' });
  if (!Array.isArray(parsed)) return 'it is not a list of plays';
  for (const play of parsed) {
    if (!isRecord(play)) return 'it holds a play that is not a mapping';
    const name = typeof play['name'] === 'string' ? play['name'] : '(unnamed)';
    const extra = Object.keys(play).find((key) => !playKeys.has(key));
    if (extra !== undefined) return `its play "${name}" holds ${extra}, which verify does not run`;
    const tasks = play['tasks'] ?? [];
    if (!Array.isArray(tasks)) return `its play "${name}" holds tasks that are not a list`;
    for (const task of tasks) {
      if (!isRecord(task)) return `its play "${name}" holds a task that is not a mapping`;
      const called = typeof task['name'] === 'string' ? task['name'] : '(unnamed)';
      const modules = Object.keys(task).filter((key) => !taskKeywords.has(key));
      const unread = modules.find((module) => !readOnlyModules.includes(module));
      if (unread !== undefined) {
        return `the task "${called}" runs ${unread}, which may change the node`;
      }
      if (modules.length !== 1) return `the task "${called}" names no one module`;
      if (modules[0] === 'ansible.builtin.command') {
        if (task['changed_when'] !== false) {
          return `the task "${called}" runs a command without changed_when: false`;
        }
        const problem = commandProblem(called, task['ansible.builtin.command']);
        if (problem !== undefined) return problem;
      }
    }
  }
  return undefined;
}

/** The variables verify sets itself, which a vars file may not: its own, and its play's. */
const verifyOwnVars: ReadonlySet<string> = new Set([
  'verify_versions',
  'verify_cases',
  'verify_inventory',
  'verify_role_files',
  'verify_play_vars_file',
  'verify_sandbox',
]);

/** Why a vars file may not be given to verify, or undefined: it may not set verify's own vars. */
export function verifyVarsProblem(vars: Readonly<Record<string, unknown>>): string | undefined {
  const taken = Object.keys(vars).find(
    (name) => verifyOwnVars.has(name) || name.startsWith('__verify'),
  );
  return taken === undefined ? undefined : `the vars file sets ${taken}, which verify sets itself`;
}

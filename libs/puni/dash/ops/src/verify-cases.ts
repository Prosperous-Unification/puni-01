import { parse } from 'yaml';
import { describeValue, isRecord, requireOnlyKeys } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { PuniCaseFileInvalid } from './failures';
import { readRoles } from './case-roles';
import type { PuniTestVmSize } from './contract';
import { readTestVmSize, scenarioArgumentPattern } from './infra-test-scenarios';
import type { PuniNodeType } from './nodes';

/**
 * Whose cases a file holds: a node type's, or `common`, those of the roles every type's playbook
 * runs (guard, base, the collector), which verify judges on every node beside its type's.
 */
export type PuniCaseScope = PuniNodeType | 'common';

/** Where a scope's case file lives, under `infra/ansible`. */
export function caseFilePath(scope: PuniCaseScope): string {
  return `tests/${scope}/cases.yml`;
}

/**
 * What a probe reads on the node, every one read-only. A `port` and a `command` probe run in a
 * transient unit whose file system is read-only and that holds no capability but reading, as root
 * or as the user `as` names.
 */
export const probeKinds = [
  'file',
  'service',
  'sshd',
  'nft',
  'user',
  'package',
  'port',
  'command',
] as const;

type PuniProbeKind = (typeof probeKinds)[number];

/**
 * A value a case states, or a Jinja template the verify play fills from the node's inventory and
 * vars, the roles' defaults and constants and the type's playbook vars: a case never holds a copy.
 */
type Templated = string;

export type PuniProbe =
  | { readonly kind: 'file'; readonly path: Templated }
  | { readonly kind: 'service'; readonly unit: Templated }
  | { readonly kind: 'sshd'; readonly user: Templated }
  | { readonly kind: 'nft'; readonly family: Templated; readonly table: Templated }
  | { readonly kind: 'user'; readonly name: Templated }
  | { readonly kind: 'package'; readonly name: Templated }
  | {
      readonly kind: 'port';
      readonly address: Templated;
      readonly port: number | Templated;
      readonly as?: Templated;
    }
  | { readonly kind: 'command'; readonly argv: readonly Templated[]; readonly as?: Templated };

/** What a probe must find; its keys are fixed by the probe's kind ({@link expectKeys}). */
type PuniExpectation = Readonly<Record<string, unknown>>;

/**
 * One named, read-only claim about a node: `leaf` is the plan leaf it proves, `040.11` for the
 * infrastructure plan's, `proxy:5.1` for the proxy plan's. `break` is a shell command, run as root
 * on a test VM only by `puni dash ops vm test`, after which this case must fail and an apply must
 * make it pass again; `noBreak` (`no_break` in the file) says why a case has none.
 */
export interface PuniVerifyCase {
  readonly id: string;
  readonly leaf: string;
  readonly claim: string;
  readonly probe: PuniProbe;
  readonly expect: PuniExpectation;
  readonly break?: string;
  readonly noBreak?: string;
  /**
   * `break_alone` in the file: why the break never shares a batch, as the case file's header says.
   */
  readonly breakAlone?: string;
}

/** A listening socket a node may have: `address` left out allows any address, `port` '*' any port. */
export interface PuniAllowedListener {
  readonly protocol: 'tcp' | 'udp';
  readonly port: number | Templated;
  readonly process: Templated;
  readonly address?: Templated;
}

/**
 * What may exist on a node of the type beyond the image's baseline: anything else fails verify
 * and names itself. Each entry of a name list may be a template that fills to a list.
 */
interface PuniInventoryLists {
  readonly listening: readonly PuniAllowedListener[];
  /** Units that may be enabled or running; `*` matches any text, `name@.service` any instance. */
  readonly services: readonly Templated[];
  /** Accounts with a login shell, or a uid of 1000 or more. */
  readonly users: readonly Templated[];
  /** Per account, the public keys (or `SHA256:` fingerprints) its authorized keys may hold. */
  readonly authorizedKeys: Readonly<Record<string, readonly Templated[]>>;
  /** Loaded nftables tables, as `family name`. */
  readonly nftTables: readonly Templated[];
  /** Packages marked as installed by hand. */
  readonly packages: readonly Templated[];
}

/**
 * A test that cannot be a probe, kept as a script under `tests/`. Its key is `path`: the playbook
 * scan refuses a `script:` key anywhere in the tree. `puni dash ops vm test` runs it on this machine
 * with `args`, each a {@link scenarioArgumentPattern}, once the cases have passed; `manual` says instead
 * why a person runs it by hand.
 */
export interface PuniScenario {
  readonly path: string;
  readonly leaf: string;
  readonly claim: string;
  readonly args?: readonly string[];
  readonly manual?: string;
}

export interface PuniCaseFile {
  readonly cases: readonly PuniVerifyCase[];
  /**
   * Which cases each role under `roles/` answers for, by case id or id prefix (`common.ssh` is
   * every case whose id starts `common.ssh.`): `puni dash ops vm test --quick` breaks a role's cases
   * when the role changed. Every case of the file is some role's.
   */
  readonly roles: Readonly<Record<string, readonly string[]>>;
  readonly inventory: PuniInventoryLists;
  readonly scenarios: readonly PuniScenario[];
  /** A script under `tests/` run as root on a fresh test VM before its first apply. */
  readonly prepare?: string;
  /** The type's own test VM size; left out, the VM is of every type's size. */
  readonly vm?: PuniTestVmSize;
}

/** The keys each kind's probe holds, those after `?` optional. */
const probeKeys: Readonly<Record<PuniProbeKind, readonly string[]>> = {
  file: ['path'],
  service: ['unit'],
  sshd: ['user'],
  nft: ['family', 'table'],
  user: ['name'],
  package: ['name'],
  port: ['address', 'port', 'as?'],
  command: ['argv', 'as?'],
};

/** The keys each kind's expectation holds, those after `?` optional. */
const expectKeys: Readonly<Record<PuniProbeKind, readonly string[]>> = {
  file: ['exists', 'mode?', 'owner?', 'group?', 'matches?', 'excludes?'],
  service: ['active?', 'enabled?'],
  sshd: ['settings'],
  nft: ['present', 'matches?', 'excludes?'],
  user: ['present', 'shell?', 'home?'],
  package: ['present'],
  port: ['reached'],
  command: ['exit?', 'stdout?', 'excludes?'],
};

const leafPattern = /^(?:\d{3}(?:\.\d+)+|proxy:\d+(?:\.\d+)*)$/u;

const isTemplate = (text: string) => text.includes('{{');

type Refuse = (problem: string) => never;

function text(value: unknown, where: string, refuse: Refuse): string {
  if (typeof value !== 'string' || value.trim() === '') {
    return refuse(`${where} is ${describeValue(value)}; expected text`);
  }
  return value;
}

/** True or false, or a template the verify play fills with one. */
function flag(value: unknown, where: string, refuse: Refuse): boolean | Templated {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string' && isTemplate(value)) return value;
  return refuse(`${where} is ${describeValue(value)}; expected true, false or a template`);
}

function texts(
  value: unknown,
  where: string,
  refuse: Refuse,
  size: 'any' | 'some' = 'any',
): string[] {
  if (!Array.isArray(value) || (size === 'some' && value.length === 0)) {
    return refuse(`${where} is ${describeValue(value)}; expected a list of text`);
  }
  return value.map((entry: unknown, index) => text(entry, `${where}[${String(index)}]`, refuse));
}

function patterns(value: unknown, where: string, refuse: Refuse): string[] {
  const list = texts(value, where, refuse);
  for (const [index, pattern] of list.entries()) {
    if (isTemplate(pattern)) continue;
    try {
      new RegExp(pattern, 'm');
    } catch (cause) {
      refuse(`${where}[${String(index)}] is not a regular expression: ${describeCause(cause)}`);
    }
  }
  return list;
}

function portOf(value: unknown, where: string, refuse: Refuse): number | string {
  if (typeof value === 'string' && isTemplate(value)) return value;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65_535) {
    return refuse(`${where} is ${describeValue(value)}; expected a port from 1 to 65535`);
  }
  return value;
}

function record(value: unknown, where: string, refuse: Refuse): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return refuse(`${where} is ${describeValue(value)}; expected a mapping`);
  return value;
}

/** Refuses keys outside `keys` and a required one left out; `?` marks an optional key. */
function keysOf(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  where: string,
  refuse: Refuse,
): void {
  requireOnlyKeys(
    value,
    keys.map((key) => key.replace(/\?$/u, '')),
    where,
    refuse,
  );
  const missing = keys.find((key) => !key.endsWith('?') && !(key in value));
  if (missing !== undefined) refuse(`${where === '' ? '' : `${where}.`}${missing} is missing`);
}

/** The nft families a table may be of. */
const nftFamilies: readonly string[] = ['ip', 'ip6', 'inet', 'arp', 'bridge', 'netdev'];

/**
 * An nft probe's family and table, each a plain word and never a template: nft reads its
 * arguments as its own command language, so the play hands it nothing else.
 */
function nftTable(probe: Readonly<Record<string, unknown>>, where: string, refuse: Refuse) {
  const family = probe['family'];
  if (typeof family !== 'string' || !nftFamilies.includes(family)) {
    return refuse(
      `${where}.family is ${describeValue(family)}; expected one of ${nftFamilies.join(', ')}`,
    );
  }
  const table = probe['table'];
  if (typeof table !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(table)) {
    return refuse(
      `${where}.table is ${describeValue(table)}; expected a table name of letters, digits, _ and -`,
    );
  }
  return { family, table };
}

function readProbe(value: unknown, where: string, refuse: Refuse): PuniProbe {
  const probe = record(value, where, refuse);
  const kind = probeKinds.find((known) => known === probe['kind']);
  if (kind === undefined) {
    return refuse(
      `${where}.kind is ${describeValue(probe['kind'])}; expected one of ${probeKinds.join(', ')}`,
    );
  }
  keysOf(probe, ['kind', ...probeKeys[kind]], where, refuse);
  const field = (key: string) => text(probe[key], `${where}.${key}`, refuse);
  const as = probe['as'] === undefined ? {} : { as: field('as') };
  switch (kind) {
    case 'file':
      return { kind, path: field('path') };
    case 'service':
      return { kind, unit: field('unit') };
    case 'sshd':
      return { kind, user: field('user') };
    case 'nft':
      return { kind, ...nftTable(probe, where, refuse) };
    case 'user':
    case 'package':
      return { kind, name: field('name') };
    case 'port':
      return {
        kind,
        address: field('address'),
        port: portOf(probe['port'], `${where}.port`, refuse),
        ...as,
      };
    case 'command':
      return { kind, argv: texts(probe['argv'], `${where}.argv`, refuse, 'some'), ...as };
  }
}

function readExpect(kind: PuniProbeKind, value: unknown, where: string, refuse: Refuse) {
  const expected = record(value, where, refuse);
  keysOf(expected, expectKeys[kind], where, refuse);
  const at = (key: string) => `${where}.${key}`;
  for (const key of ['exists', 'present', 'reached', 'active', 'enabled']) {
    if (key in expected) flag(expected[key], at(key), refuse);
  }
  for (const key of ['matches', 'excludes', 'stdout']) {
    if (key in expected) patterns(expected[key], at(key), refuse);
  }
  for (const key of ['owner', 'group', 'shell', 'home']) {
    if (key in expected) text(expected[key], at(key), refuse);
  }
  if ('mode' in expected && !/^0[0-7]{3,4}$/u.test(String(expected['mode']))) {
    refuse(
      `${at('mode')} is ${describeValue(expected['mode'])}; expected an octal mode as text, as '0644'`,
    );
  }
  if ('exit' in expected && !Number.isInteger(expected['exit'])) {
    refuse(`${at('exit')} is ${describeValue(expected['exit'])}; expected an exit code`);
  }
  if (kind === 'file' && expected['exists'] === false && Object.keys(expected).length > 1) {
    refuse(`${where} expects the file absent, so it can say nothing more of it`);
  }
  if (kind === 'service' && Object.keys(expected).length === 0) {
    refuse(`${where} says neither active nor enabled`);
  }
  if (kind === 'sshd') {
    const settings = record(expected['settings'], at('settings'), refuse);
    if (Object.keys(settings).length === 0) refuse(`${at('settings')} names no setting`);
    for (const [key, setting] of Object.entries(settings)) {
      if (key !== key.toLowerCase()) {
        refuse(`${at('settings')}.${key} is not as sshd -T prints it, in lower case`);
      }
      text(setting, `${at('settings')}.${key}`, refuse);
    }
  }
  return expected;
}

function readCase(value: unknown, where: string, type: PuniCaseScope, refuse: Refuse) {
  const entry = record(value, where, refuse);
  const keys = ['id', 'leaf', 'claim', 'probe', 'expect', 'break?', 'no_break?', 'break_alone?'];
  keysOf(entry, keys, where, refuse);
  if ('break' in entry && 'no_break' in entry)
    refuse(`${where} has a break and says why it has none (no_break); keep one`);
  if ('break_alone' in entry && !('break' in entry))
    refuse(`${where}.break_alone says why a break runs alone, and the case has no break`);
  const id = text(entry['id'], `${where}.id`, refuse);
  if (!new RegExp(`^${type}(?:\\.[a-z0-9]+(?:-[a-z0-9]+)*)+$`, 'u').test(id)) {
    refuse(`${where}.id is ${id}; expected ${type}. and dotted words, as ${type}.ssh.key-only`);
  }
  const leaf = text(entry['leaf'], `${where}.leaf`, refuse);
  if (!leafPattern.test(leaf)) {
    refuse(
      `${where}.leaf is ${leaf}; expected the plan leaf the case proves, as 040.11, or proxy:5.1 for the proxy plan's`,
    );
  }
  const probe = readProbe(entry['probe'], `${where}.probe`, refuse);
  return {
    id,
    leaf,
    claim: text(entry['claim'], `${where}.claim`, refuse),
    probe,
    expect: readExpect(probe.kind, entry['expect'], `${where}.expect`, refuse),
    ...(entry['break'] === undefined
      ? {}
      : { break: text(entry['break'], `${where}.break`, refuse) }),
    ...('no_break' in entry
      ? { noBreak: text(entry['no_break'], `${where}.no_break`, refuse) }
      : {}),
    ...('break_alone' in entry
      ? { breakAlone: text(entry['break_alone'], `${where}.break_alone`, refuse) }
      : {}),
  };
}

function readListener(value: unknown, where: string, refuse: Refuse): PuniAllowedListener {
  const entry = record(value, where, refuse);
  keysOf(entry, ['protocol', 'port', 'process', 'address?'], where, refuse);
  const protocol = entry['protocol'];
  if (protocol !== 'tcp' && protocol !== 'udp') {
    return refuse(`${where}.protocol is ${describeValue(protocol)}; expected tcp or udp`);
  }
  return {
    protocol,
    // '*' is any port: a kernel socket whose port is picked as it opens, such as WireGuard's.
    port: entry['port'] === '*' ? '*' : portOf(entry['port'], `${where}.port`, refuse),
    // '' is a socket the kernel holds, which ss shows with no process.
    process: entry['process'] === '' ? '' : text(entry['process'], `${where}.process`, refuse),
    ...(entry['address'] === undefined
      ? {}
      : { address: text(entry['address'], `${where}.address`, refuse) }),
  };
}

function readInventory(value: unknown, refuse: Refuse): PuniInventoryLists {
  const where = 'inventory';
  const lists = record(value, where, refuse);
  const keys = ['listening', 'services', 'users', 'authorized_keys', 'nft_tables', 'packages'];
  keysOf(lists, keys, where, refuse);
  const listening = lists['listening'];
  if (!Array.isArray(listening)) {
    return refuse(`${where}.listening is ${describeValue(listening)}; expected a list`);
  }
  const keyLists = record(lists['authorized_keys'], `${where}.authorized_keys`, refuse);
  return {
    listening: listening.map((entry: unknown, index) =>
      readListener(entry, `${where}.listening[${String(index)}]`, refuse),
    ),
    services: texts(lists['services'], `${where}.services`, refuse),
    users: texts(lists['users'], `${where}.users`, refuse),
    authorizedKeys: Object.fromEntries(
      Object.entries(keyLists).map(([user, keys]) => [
        user,
        typeof keys === 'string'
          ? [text(keys, `${where}.authorized_keys.${user}`, refuse)]
          : texts(keys, `${where}.authorized_keys.${user}`, refuse),
      ]),
    ),
    nftTables: texts(lists['nft_tables'], `${where}.nft_tables`, refuse),
    packages: texts(lists['packages'], `${where}.packages`, refuse),
  };
}

function readScenario(value: unknown, where: string, refuse: Refuse): PuniScenario {
  const entry = record(value, where, refuse);
  keysOf(entry, ['path', 'leaf', 'claim', 'args?', 'manual?'], where, refuse);
  const leaf = text(entry['leaf'], `${where}.leaf`, refuse);
  if (!leafPattern.test(leaf)) refuse(`${where}.leaf is ${leaf}; expected a plan leaf`);
  if ((entry['args'] === undefined) === (entry['manual'] === undefined)) {
    refuse(
      `${where} says neither, or both, how puni dash ops vm test runs it (args) and why a person does (manual)`,
    );
  }
  const args = entry['args'] === undefined ? [] : texts(entry['args'], `${where}.args`, refuse);
  for (const [index, arg] of args.entries()) {
    if (isTemplate(arg) && !scenarioArgumentPattern.test(arg)) {
      refuse(`${where}.args[${String(index)}] is ${arg}; expected {{ NAME }} or {{ NAME[N] }}`);
    }
  }
  return {
    path: text(entry['path'], `${where}.path`, refuse),
    leaf,
    claim: text(entry['claim'], `${where}.claim`, refuse),
    ...(entry['manual'] === undefined
      ? { args }
      : { manual: text(entry['manual'], `${where}.manual`, refuse) }),
  };
}

/** Reads a type's case file, or throws {@link PuniCaseFileInvalid} naming the field at fault. */
export function readCaseFile(file: string, source: string, type: PuniCaseScope): PuniCaseFile {
  const refuse: Refuse = (problem) => {
    throw new PuniCaseFileInvalid({ details: { file, problem } });
  };
  let parsed: unknown;
  try {
    parsed = parse(source);
  } catch (cause) {
    return refuse(`is not valid YAML: ${describeCause(cause).split('\n')[0] ?? ''}`);
  }
  const top = record(parsed, 'the file', refuse);
  keysOf(top, ['cases', 'roles', 'inventory', 'scenarios?', 'prepare?', 'vm?'], '', refuse);
  if (type === 'common' && 'prepare' in top)
    refuse("prepare is a type's own: the common file holds none");
  if (type === 'common' && 'vm' in top) refuse("vm is a type's own: the common file holds none");
  const listed = top['cases'];
  if (!Array.isArray(listed)) return refuse(`cases is ${describeValue(listed)}; expected a list`);
  if (listed.length === 0) return refuse('cases is empty; a case file holds at least one case');
  const cases = listed.map((entry: unknown, index) =>
    readCase(entry, `cases[${String(index)}]`, type, refuse),
  );
  for (const [index, entry] of cases.entries()) {
    const first = cases.findIndex((other) => other.id === entry.id);
    if (first !== index) {
      refuse(`cases[${String(index)}].id ${entry.id} repeats cases[${String(first)}].id`);
    }
  }
  const scenarios = top['scenarios'] ?? [];
  if (!Array.isArray(scenarios)) {
    return refuse(`scenarios is ${describeValue(scenarios)}; expected a list`);
  }
  return {
    cases,
    roles: readRoles(top['roles'], cases, refuse),
    inventory: readInventory(top['inventory'], refuse),
    scenarios: scenarios.map((entry: unknown, index) =>
      readScenario(entry, `scenarios[${String(index)}]`, refuse),
    ),
    ...('prepare' in top ? { prepare: text(top['prepare'], 'prepare', refuse) } : {}),
    ...('vm' in top ? { vm: readTestVmSize(top['vm'], refuse) } : {}),
  };
}

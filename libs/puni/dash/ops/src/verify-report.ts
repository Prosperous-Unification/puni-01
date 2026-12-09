import { describeValue, isRecord, requireOnlyKeys } from '@puni-monorepo/shared-checkout';
import { isSyntaxError } from '@puni-monorepo/shared-failures';
import { PuniCaseFileInvalid } from './failures';
import { probeKinds, type PuniCaseFile, type PuniProbe, type PuniVerifyCase } from './verify-cases';
import {
  inventorySources,
  judgeInventory,
  keyFilesProblem,
  readSomething,
  starKeysProblem,
} from './verify-inventory';
import {
  contentFails,
  decoded,
  inventoryLists,
  isJson,
  kindOf,
  type PuniInventoryListName,
  type PuniJson,
  linesOf,
  objectsOf,
  type PuniVerifyBaseline,
  startedOutput,
  textOf,
  verifyTasks,
} from './verify-observed';

export { inventoryLists, type PuniVerifyBaseline, verifyTasks } from './verify-observed';

export const baselinePath = 'tests/baseline.json';

export function readBaseline(file: string, text: string): PuniVerifyBaseline {
  const refuse = (problem: string): never => {
    throw new PuniCaseFileInvalid({ details: { file, problem } });
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    if (!isSyntaxError(cause)) throw cause;
    return refuse('is not valid JSON');
  }
  if (!isRecord(parsed)) return refuse('is not a JSON object');
  const keys = ['image', 'packages', 'services', 'users', 'nftTables', 'listening'];
  requireOnlyKeys(parsed, keys, '', refuse);
  const names = (key: string): string[] => {
    const value = parsed[key];
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
      return refuse(`${key} is ${describeValue(value)}; expected a list of names`);
    }
    return value.filter((entry): entry is string => typeof entry === 'string');
  };
  const image = parsed['image'];
  if (typeof image !== 'string') return refuse(`image is ${describeValue(image)}; expected text`);
  const listening = parsed['listening'];
  if (!Array.isArray(listening)) {
    return refuse(`listening is ${describeValue(listening)}; expected a list`);
  }
  return {
    image,
    packages: names('packages'),
    services: names('services'),
    users: names('users'),
    nftTables: names('nftTables'),
    listening: listening.map((entry: unknown, index) => {
      const where = `listening[${String(index)}]`;
      if (!isRecord(entry))
        return refuse(`${where} is ${describeValue(entry)}; expected a mapping`);
      requireOnlyKeys(entry, ['protocol', 'port', 'process', 'address'], where, refuse);
      const { protocol, port, process, address } = entry;
      if (
        (protocol !== 'tcp' && protocol !== 'udp') ||
        typeof port !== 'number' ||
        typeof process !== 'string' ||
        (address !== undefined && typeof address !== 'string')
      ) {
        return refuse(`${where} is ${describeValue(entry)}; expected protocol, port and process`);
      }
      return { protocol, port, process, ...(address === undefined ? {} : { address }) };
    }),
  };
}

export interface PuniCaseVerdict {
  readonly id: string;
  readonly leaf: string;
  readonly claim: string;
  readonly passed: boolean;
  readonly reason?: string;
}

/** `found` names what is on the node and no list allows. */
export interface PuniInventoryVerdict {
  readonly list: PuniInventoryListName;
  readonly passed: boolean;
  readonly found: readonly string[];
  readonly reason?: string;
}

export interface PuniVerifyReadout {
  readonly cases: readonly PuniCaseVerdict[];
  readonly inventory: readonly PuniInventoryVerdict[];
  /** Why the play itself failed; a case or list it reported nothing of fails too. */
  readonly failed?: string;
}

interface Observed {
  readonly tasks: ReadonlyMap<string, PuniJson>;
  readonly failed?: string;
}

function observe(
  node: string,
  run: { readonly stdout: string; readonly exitCode: number | null },
): Observed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout);
  } catch (cause) {
    if (!isSyntaxError(cause)) throw cause;
    parsed = undefined;
  }
  if (!isJson(parsed)) {
    return {
      tasks: new Map(),
      failed: `ansible-playbook exited ${String(run.exitCode)} without a report`,
    };
  }
  const tasks = new Map<string, PuniJson>();
  let failed: string | undefined;
  const ignored: ReadonlySet<string> = new Set([
    verifyTasks.resolveCases,
    verifyTasks.resolveInventory,
  ]);
  for (const play of objectsOf(parsed['plays'])) {
    for (const task of objectsOf(play['tasks'])) {
      const name = isJson(task['task']) ? textOf(task['task']['name']) : '';
      const hosts = isJson(task['hosts']) ? task['hosts'] : {};
      const outcome = hosts[node];
      if (!isJson(outcome)) continue;
      tasks.set(name, outcome);
      if (failed !== undefined) continue;
      const changed =
        outcome['changed'] === true ||
        objectsOf(outcome['results']).some((looped) => looped['changed'] === true);
      if (changed) {
        failed = `the task "${name}" reports a change`;
      } else if (outcome['unreachable'] === true) {
        failed = `the node could not be reached at the task "${name}"`;
      } else if (outcome['failed'] === true && !ignored.has(name)) {
        failed = `the task "${name}" failed`;
      }
    }
  }
  if (failed === undefined && run.exitCode !== 0)
    failed = `ansible-playbook exited ${String(run.exitCode)}`;
  return failed === undefined ? { tasks } : { tasks, failed };
}

/** Each loop entry's outcome of a task, by the id of the case it probed. */
function byCase(
  tasks: ReadonlyMap<string, PuniJson>,
  name: string,
  depth: 'top' | 'nested' = 'top',
): Map<string, PuniJson> {
  const outcomes = new Map<string, PuniJson>();
  for (const outcome of objectsOf(tasks.get(name)?.['results'])) {
    const outer = isJson(outcome['item']) ? outcome['item'] : {};
    const looped = depth === 'nested' && isJson(outer['item']) ? outer['item'] : outer;
    if (typeof looped['id'] === 'string') outcomes.set(looped['id'], outcome);
  }
  return outcomes;
}

/** The first line of what a probe printed to stderr, or that it printed nothing. */
const firstLine = (text: unknown): string => linesOf(text)[0] ?? 'it printed nothing';

/** Whether a resolved probe is one of the kinds a case may name. */
const isProbe = (value: unknown): value is PuniProbe =>
  isJson(value) && (probeKinds as readonly unknown[]).includes(value['kind']);

/** Why a case fails, or undefined when it holds. */
function judgeCase(
  probed: PuniVerifyCase,
  stated: PuniJson,
  tasks: ReadonlyMap<string, PuniJson>,
): string | undefined {
  const { id, probe } = probed;
  const expected: PuniJson = probed.expect;
  // A flag given as a template must resolve to true or false; anything else is no expectation.
  for (const key of ['exists', 'present', 'reached', 'active', 'enabled']) {
    const value = expected[key];
    if (value !== undefined && typeof value !== 'boolean') {
      return `its expect.${key} resolves to ${kindOf(value)}, not true or false`;
    }
  }
  const missing = 'the play reports no result for it';
  switch (probe.kind) {
    case 'file': {
      const stat = byCase(tasks, verifyTasks.statFiles).get(id)?.['stat'];
      if (!isJson(stat) || typeof stat['exists'] !== 'boolean') return missing;
      if (expected['exists'] === false) return stat['exists'] ? 'it exists' : undefined;
      if (!stat['exists']) return 'it does not exist';
      const mode = textOf(expected['mode']);
      if (mode !== '' && Number.parseInt(textOf(stat['mode']), 8) !== Number.parseInt(mode, 8)) {
        return `its mode is ${textOf(stat['mode'])}, not ${mode}`;
      }
      for (const [key, field] of [
        ['owner', 'pw_name'],
        ['group', 'gr_name'],
      ] as const) {
        const want = expected[key];
        if (want !== undefined && textOf(stat[field]) !== textOf(want)) {
          // What a template gave is never printed: it may hold what is not.
          return `its ${key} is ${textOf(stat[field])}, not what expect.${key} gives`;
        }
      }
      if (expected['matches'] === undefined && expected['excludes'] === undefined) return undefined;
      const read = byCase(tasks, verifyTasks.readFiles, 'nested').get(id);
      if (read === undefined || typeof read['content'] !== 'string') {
        return 'its content was not read; it is not a regular file';
      }
      return contentFails(decoded(read['content']), expected, 'its content', stated);
    }
    case 'service': {
      const shown = byCase(tasks, verifyTasks.showServices).get(id);
      if (shown === undefined) return missing;
      const state = new Map<string, string>(
        linesOf(shown['stdout']).map((line): [string, string] => [
          line.split('=')[0] ?? '',
          line.slice(line.indexOf('=') + 1),
        ]),
      );
      if (state.get('LoadState') !== 'loaded')
        return `it is ${state.get('LoadState') ?? 'unknown'} to systemd`;
      const active = state.get('ActiveState') ?? '';
      if (expected['active'] === true && active !== 'active') return `it is ${active}, not active`;
      if (expected['active'] === false && active === 'active') return 'it is active';
      // enabled-runtime is gone at the next boot: it does not start the unit from boot.
      const enabled = ['enabled', 'alias'].includes(state.get('UnitFileState') ?? '');
      if (expected['enabled'] === true && !enabled) {
        return `it is ${state.get('UnitFileState') ?? 'unknown'}, not enabled`;
      }
      if (expected['enabled'] === false && enabled) return 'it is enabled';
      return undefined;
    }
    case 'sshd': {
      const read = byCase(tasks, verifyTasks.readSshd).get(id);
      if (read === undefined || read['rc'] !== 0) return 'sshd -T could not read its settings';
      const given = new Map<string, string[]>();
      for (const line of linesOf(read['stdout'])) {
        const [key = '', ...rest] = line.split(/\s+/u);
        given.set(key, [...(given.get(key) ?? []), rest.join(' ')]);
      }
      const settings = isJson(expected['settings']) ? expected['settings'] : {};
      if (Object.keys(settings).length === 0) return 'its expect.settings resolves to no setting';
      for (const [key, want] of Object.entries(settings)) {
        const got = (given.get(key) ?? []).join(' ');
        const norm = (text: string) => text.trim().replaceAll(/\s+/gu, ' ');
        if (norm(got) !== norm(textOf(want))) {
          return `sshd gives ${probe.user} ${key} ${got === '' ? '(unset)' : got}, not ${textOf(want)}`;
        }
      }
      return undefined;
    }
    case 'nft': {
      const read = byCase(tasks, verifyTasks.listNft).get(id);
      if (read === undefined) return missing;
      const present = read['rc'] === 0;
      const table = `${probe.family} ${probe.table}`;
      // Only nft's own answer that the table is not there says it is absent.
      const absent =
        read['rc'] === 1 && linesOf(read['stderr'])[0] === 'Error: No such file or directory';
      if (!present && !absent) {
        return `nft could not list it: ${firstLine(read['stderr'])}`;
      }
      if (expected['present'] === false)
        return present ? `the table ${table} is loaded` : undefined;
      if (!present) return `the table ${table} is not loaded`;
      return contentFails(textOf(read['stdout']), expected, `the table ${table}`, stated);
    }
    case 'user': {
      const facts = tasks.get(verifyTasks.listAccounts)?.['ansible_facts'];
      const accounts =
        isJson(facts) && isJson(facts['getent_passwd']) ? facts['getent_passwd'] : undefined;
      if (accounts === undefined) return missing;
      const entry = accounts[probe.name];
      if (expected['present'] === false)
        return entry === undefined ? undefined : 'the account exists';
      if (!Array.isArray(entry)) return 'the account does not exist';
      for (const [key, index] of [
        ['home', 4],
        ['shell', 5],
      ] as const) {
        const want = expected[key];
        if (want !== undefined && textOf(entry[index]) !== textOf(want)) {
          return `its ${key} is ${textOf(entry[index])}, not what expect.${key} gives`;
        }
      }
      return undefined;
    }
    case 'package': {
      const listed = tasks.get(verifyTasks.listPackages);
      if (listed === undefined || !readSomething(listed, 'stdout')) return missing;
      const installed = linesOf(listed['stdout']).some((line) => {
        const [name, status = ''] = line.split('\t');
        // Its second letter is the state: i, installed, whether held (hi) or not (ii).
        return name === probe.name && status.charAt(1) === 'i';
      });
      if (expected['present'] === false) return installed ? 'it is installed' : undefined;
      return installed ? undefined : 'it is not installed';
    }
    case 'port': {
      const tried = byCase(tasks, verifyTasks.tryPorts).get(id);
      if (tried === undefined) return missing;
      const output = startedOutput(tried);
      if (output === undefined)
        return `its sandbox did not start it: ${firstLine(tried['stderr'])}`;
      // The probe ends by printing reached or refused; anything else is a probe that did not run.
      const said = linesOf(output).at(-1);
      if (tried['rc'] !== 0 || (said !== 'reached' && said !== 'refused')) {
        return `the port probe did not run: ${firstLine(tried['stderr'])}`;
      }
      const reached = said === 'reached';
      if (reached === expected['reached']) return undefined;
      return reached ? 'it is reached' : 'it is not reached';
    }
    case 'command': {
      const ran = byCase(tasks, verifyTasks.runCommands).get(id);
      if (ran === undefined) return missing;
      const output = startedOutput(ran);
      if (output === undefined) return `its sandbox did not start it: ${firstLine(ran['stderr'])}`;
      // The shell that starts it exits 126 or 127 when it cannot run the program.
      if (ran['rc'] === 126 || ran['rc'] === 127) {
        // What it printed names the program, which a template filled: not printed.
        return `its program did not start: it exits ${textOf(ran['rc'])}`;
      }
      const exit = typeof expected['exit'] === 'number' ? expected['exit'] : 0;
      if (ran['rc'] !== exit) return `it exits ${textOf(ran['rc'])}, not ${String(exit)}`;
      return contentFails(output, expected, 'its output', stated);
    }
  }
}

/**
 * The verdict of each case and list from the verify play's JSON report. A case whose values did
 * not resolve, or of which the report says nothing, fails; so does a list.
 */
export function readVerifyRun(
  node: string,
  run: { readonly stdout: string; readonly exitCode: number | null },
  file: PuniCaseFile,
  baseline: PuniVerifyBaseline,
): PuniVerifyReadout {
  const { tasks, failed } = observe(node, run);
  const resolved = new Map<number, PuniJson | string>();
  for (const outcome of objectsOf(tasks.get(verifyTasks.resolveCases)?.['results'])) {
    const index = Number(outcome['item']);
    resolved.set(index, isJson(outcome['msg']) ? outcome['msg'] : textOf(outcome['msg']));
  }
  let misplaced: string | undefined;
  const cases = file.cases.map((stated, index): PuniCaseVerdict => {
    const { id, leaf, claim } = stated;
    const rendered = resolved.get(index);
    const other = isJson(rendered) && rendered['id'] !== id ? textOf(rendered['id']) : undefined;
    if (other !== undefined) misplaced ??= `the play resolved ${other} in the place of ${id}`;
    const reason =
      other !== undefined
        ? `the play resolved ${other} in its place`
        : rendered === undefined
          ? 'the play reports no result for it'
          : typeof rendered === 'string'
            ? `its values do not resolve: ${rendered}`
            : !isProbe(rendered['probe'])
              ? `its probe resolves to ${kindOf(rendered['probe'])}, not a probe`
              : !isJson(rendered['expect'])
                ? `its expect resolves to ${kindOf(rendered['expect'])}, not a mapping`
                : judgeCase(
                    { ...stated, probe: rendered['probe'], expect: rendered['expect'] },
                    stated.expect,
                    tasks,
                  );
    return reason === undefined
      ? { id, leaf, claim, passed: true }
      : { id, leaf, claim, passed: false, reason };
  });
  const lists = new Map<string, PuniJson | string | unknown[]>();
  for (const outcome of objectsOf(tasks.get(verifyTasks.resolveInventory)?.['results'])) {
    const value = outcome['msg'];
    lists.set(
      textOf(outcome['item']),
      outcome['failed'] === true
        ? textOf(value)
        : Array.isArray(value)
          ? value
          : isJson(value)
            ? value
            : textOf(value),
    );
  }
  const inventory = inventoryLists.map((list): PuniInventoryVerdict => {
    const value = lists.get(list);
    const problem =
      value === undefined
        ? 'the play reports no result for it'
        : typeof value === 'string'
          ? `its values do not resolve: ${value}`
          : Object.entries(inventorySources[list]).some(
                ([name, field]) => !readSomething(tasks.get(name), field),
              )
            ? list === 'authorized_keys'
              ? 'the play reports no keys read'
              : 'the play reports nothing it reads'
            : list === 'authorized_keys'
              ? (starKeysProblem(value) ?? keyFilesProblem(tasks))
              : undefined;
    if (problem !== undefined) return { list, passed: false, found: [], reason: problem };
    const found = judgeInventory(list, value, baseline, tasks);
    return found.length === 0
      ? { list, passed: true, found }
      : {
          list,
          passed: false,
          found,
          reason: `the node has ${String(found.length)} the list does not allow`,
        };
  });
  const failure = failed ?? misplaced;
  return failure === undefined ? { cases, inventory } : { cases, inventory, failed: failure };
}

import {
  allows,
  decoded,
  fingerprintOf,
  isJson,
  kindOf,
  type PuniJson,
  linesOf,
  namesOf,
  optionsOf,
  objectsOf,
  type PuniInventoryListName,
  type PuniVerifyBaseline,
  textOf,
  unitNamed,
  verifyTasks,
} from './verify-observed';

/**
 * What the play found at each authorized key path it looked at, each named by its path: Ansible's
 * stat of a path that is not there names none, so the loop's item does.
 */
const keyFileStats = (tasks: ReadonlyMap<string, PuniJson>): readonly PuniJson[] =>
  objectsOf(tasks.get(verifyTasks.statAuthorizedKeys)?.['results']).flatMap((outcome) =>
    isJson(outcome['stat']) ? [{ ...outcome['stat'], path: textOf(outcome['item']) }] : [],
  );

/** Why the key files fail: one the play found, a regular file, that it did not read. */
function unreadKeyFile(tasks: ReadonlyMap<string, PuniJson>): string | undefined {
  const read = new Set(
    objectsOf(tasks.get(verifyTasks.readAuthorizedKeys)?.['results']).flatMap((outcome) => {
      const looped = outcome['item'];
      const stat = isJson(looped) && isJson(looped['stat']) ? looped['stat'] : {};
      return typeof outcome['content'] === 'string' ? [textOf(stat['path'])] : [];
    }),
  );
  return keyFileStats(tasks)
    .filter((stat) => stat['exists'] === true && stat['isreg'] === true)
    .map((stat) => textOf(stat['path']))
    .filter((path) => !read.has(path))
    .map((path) => `the play reports a key file it did not read: ${path}`)[0];
}

/** What a reading task gives: a command its output, a slurp content, a loop results, getent facts. */
type PuniReadField = 'stdout' | 'content' | 'results' | 'ansible_facts';

/**
 * Whether a task's outcome holds what it read, in `field`: it neither failed nor, but a loop
 * that had nothing to loop over, was skipped.
 */
export function readSomething(outcome: PuniJson | undefined, field: PuniReadField): boolean {
  if (outcome === undefined || outcome['failed'] === true) return false;
  const value = outcome[field];
  if (field === 'results') return Array.isArray(value);
  if (outcome['skipped'] === true) return false;
  if (field === 'stdout' || field === 'content') return typeof value === 'string';
  // getent's facts hold the accounts it read.
  return isJson(value) && isJson(value['getent_passwd']);
}

/**
 * Why the key files fail before their keys are judged: a home the play has no stat of a key
 * file in, or a regular key file it found and did not read.
 */
export function keyFilesProblem(tasks: ReadonlyMap<string, PuniJson>): string | undefined {
  const facts = tasks.get(verifyTasks.listAccounts)?.['ansible_facts'];
  const accounts = isJson(facts) && isJson(facts['getent_passwd']) ? facts['getent_passwd'] : {};
  const statted = new Set(keyFileStats(tasks).map((stat) => textOf(stat['path'])));
  const homes = new Set(
    Object.values(accounts).flatMap((entry) => (Array.isArray(entry) ? [textOf(entry[4])] : [])),
  );
  for (const home of homes) {
    for (const file of ['authorized_keys', 'authorized_keys2']) {
      const path = `${home}/.ssh/${file}`;
      if (!statted.has(path)) return `the play reports no stat of ${path}`;
    }
  }
  return unreadKeyFile(tasks);
}

/** A listener as ss prints it: protocol, address and port, and the processes that hold it. */
function listenersOf(text: unknown) {
  return linesOf(text).flatMap((line) => {
    const fields = line.split(/\s+/u);
    const [protocol = '', , , , local = ''] = fields;
    const at = local.lastIndexOf(':');
    if (at < 0) return [];
    // ss prints an address bound to an interface as [2001:db8::1]%eth0, fe80::1%eth0 or
    // 127.0.0.53%lo: the interface goes, then the brackets.
    const address = local
      .slice(0, at)
      .replace(/%[^\]]*$/u, '')
      .replace(/^\[(.*)\]$/u, '$1')
      .replace(/%.*$/u, '');
    const processes = [...line.matchAll(/\("([^"]+)",pid=(\d+)/gu)].map((match) => ({
      name: match[1] ?? '',
      pid: match[2] ?? '',
    }));
    return [{ protocol, address, port: local.slice(at + 1), processes }];
  });
}

/**
 * Whether the lists allow a socket: every process that holds it must be allowed it by an entry of
 * its protocol, port (`*` for any) and address. The system manager, systemd as pid 1, which holds
 * a socket it activates a service by, may hold any socket beside that service; a socket it holds
 * alone needs its own entry, and one no process holds, the kernel's, an entry whose process is ''
 * or '*'.
 */
function allowedListener(
  allowed: readonly PuniJson[],
  found: ReturnType<typeof listenersOf>[number],
): boolean {
  const entries = allowed.filter(
    (entry) =>
      textOf(entry['protocol']) === found.protocol &&
      allows([textOf(entry['port'])], found.port) &&
      (entry['address'] === undefined ||
        allows([textOf(entry['address']).replace(/^\[(.*)\]$/u, '$1')], found.address)),
  );
  if (found.processes.length === 0) {
    return entries.some((entry) => ['', '*'].includes(textOf(entry['process'])));
  }
  const held = found.processes.filter(({ name, pid }) => name !== 'systemd' || pid !== '1');
  return (held.length === 0 ? found.processes : held).every(({ name }) =>
    entries.some((entry) => allows([textOf(entry['process'])], name)),
  );
}

/** The mappings the reserved user `*` resolved to: each user to the keys it gives them. */
const starMappings = (allowed: unknown): readonly unknown[] =>
  isJson(allowed) ? namesOfNested(allowed['*']) : [];

const namesOfNested = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value.flatMap(namesOfNested) : value === undefined ? [] : [value];

/**
 * Why the authorized keys' `*` entries did not resolve to mappings of user to a list of keys, or
 * undefined when they did.
 */
export function starKeysProblem(allowed: unknown): string | undefined {
  for (const mapping of starMappings(allowed)) {
    const keysListed =
      isJson(mapping) &&
      Object.values(mapping).every(
        (keys) => Array.isArray(keys) && keys.every((key) => typeof key === 'string'),
      );
    if (!keysListed) {
      const kind = isJson(mapping)
        ? 'a mapping whose values are not all lists of keys'
        : kindOf(mapping);
      return `authorized_keys.* resolves to ${kind}, not a mapping of user to a list of keys`;
    }
  }
  return undefined;
}

/** Each user's allowed key lines: their own list, and what each `*` mapping gives them. */
function keysByUser(allowed: unknown): ReadonlyMap<string, readonly string[]> {
  const byUser = new Map<string, string[]>();
  const add = (user: string, keys: unknown) => {
    byUser.set(user, [...(byUser.get(user) ?? []), ...namesOf(keys)]);
  };
  if (isJson(allowed)) {
    for (const [user, keys] of Object.entries(allowed)) if (user !== '*') add(user, keys);
  }
  for (const mapping of starMappings(allowed)) {
    if (isJson(mapping)) for (const [user, keys] of Object.entries(mapping)) add(user, keys);
  }
  return byUser;
}

/** What on the node a list does not allow, by the list's name. */
export function judgeInventory(
  name: PuniInventoryListName,
  allowed: unknown,
  baseline: PuniVerifyBaseline,
  tasks: ReadonlyMap<string, PuniJson>,
): readonly string[] {
  switch (name) {
    case 'listening': {
      const entries = [
        ...baseline.listening,
        ...(Array.isArray(allowed) ? (allowed as readonly unknown[]).flat() : []),
      ].filter(isJson);
      return listenersOf(tasks.get(verifyTasks.listSockets)?.['stdout'])
        .filter((found) => !allowedListener(entries, found))
        .map(
          ({ protocol, address, port, processes }) =>
            `${protocol} ${address.includes(':') ? `[${address}]` : address}:${port} (${processes.map(({ name }) => name).join(', ')})`,
        );
    }
    case 'services': {
      const patterns = [...baseline.services, ...namesOf(allowed)];
      const units = [
        ...linesOf(tasks.get(verifyTasks.listEnabledUnits)?.['stdout']),
        ...linesOf(tasks.get(verifyTasks.listRunningServices)?.['stdout']),
      ].map((line) => line.split(/\s+/u)[0] ?? '');
      return [...new Set(units)]
        .filter((unit) => unit !== '' && !allows(patterns, unit))
        .map(unitNamed);
    }
    case 'users': {
      const patterns = [...baseline.users, ...namesOf(allowed)];
      const shells = new Set(
        decoded(tasks.get(verifyTasks.readShells)?.['content'])
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '' && !line.startsWith('#')),
      );
      const facts = tasks.get(verifyTasks.listAccounts)?.['ansible_facts'];
      const accounts =
        isJson(facts) && isJson(facts['getent_passwd']) ? facts['getent_passwd'] : {};
      return Object.entries(accounts)
        .filter(([, entry]) => {
          if (!Array.isArray(entry)) return false;
          const uid = Number(entry[1]);
          // An empty shell is /bin/sh, as login reads it.
          return shells.has(textOf(entry[5]) || '/bin/sh') || (uid >= 1000 && uid !== 65_534);
        })
        .map(([user]) => user)
        .filter((user) => !allows(patterns, user));
    }
    case 'authorized_keys': {
      const lists = keysByUser(allowed);
      const facts = tasks.get(verifyTasks.listAccounts)?.['ansible_facts'];
      const accounts =
        isJson(facts) && isJson(facts['getent_passwd']) ? facts['getent_passwd'] : {};
      const found: string[] = [];
      const usersOf = (path: string) => {
        const home = path.replace(/\/\.ssh\/authorized_keys2?$/u, '');
        return Object.entries(accounts)
          .filter(([, entry]) => Array.isArray(entry) && textOf(entry[4]) === home)
          .map(([user]) => user);
      };
      for (const stat of keyFileStats(tasks)) {
        if (stat['exists'] === true && stat['isreg'] !== true) {
          const path = textOf(stat['path']);
          found.push(`${usersOf(path).join(', ') || path}: ${path} is not a regular file`);
        }
      }
      for (const outcome of objectsOf(tasks.get(verifyTasks.readAuthorizedKeys)?.['results'])) {
        const looped = outcome['item'];
        const stat = isJson(looped) && isJson(looped['stat']) ? looped['stat'] : {};
        const path = textOf(stat['path']);
        const users = usersOf(path);
        const permitted = new Set(
          users
            .flatMap((user) => lists.get(user) ?? [])
            .flatMap((line) => fingerprintOf(line) ?? []),
        );
        for (const line of decoded(outcome['content']).split('\n')) {
          if (line.trim() === '' || line.trim().startsWith('#')) continue;
          const key = fingerprintOf(line, 'found') ?? 'a line that holds no key';
          // cert-authority makes a key sign certificates sshd accepts for the account.
          const options = optionsOf(line).replaceAll(/"(?:\\.|[^"\\])*"/gu, '""');
          const authority = /(?:^|,)cert-authority(?:,|$)/iu.test(options.trim());
          if (!permitted.has(key) || authority) {
            found.push(
              `${users.join(', ') || path}: ${key}${authority ? ' as a certificate authority' : ''}`,
            );
          }
        }
      }
      return found;
    }
    case 'nft_tables': {
      const patterns = [...baseline.nftTables, ...namesOf(allowed)];
      return linesOf(tasks.get(verifyTasks.listNftTables)?.['stdout'])
        .map((line) => line.replace(/^table\s+/u, ''))
        .filter((table) => !allows(patterns, table));
    }
    case 'packages': {
      const patterns = [...baseline.packages, ...namesOf(allowed)];
      return linesOf(tasks.get(verifyTasks.listManualPackages)?.['stdout']).filter(
        (name) => !allows(patterns, name),
      );
    }
  }
}

/**
 * Which task's result each inventory list is judged from, and what it must give; a list whose
 * task gave nothing fails.
 */
export const inventorySources: Readonly<
  Record<PuniInventoryListName, Readonly<Record<string, PuniReadField>>>
> = {
  listening: { [verifyTasks.listSockets]: 'stdout' },
  services: {
    [verifyTasks.listEnabledUnits]: 'stdout',
    [verifyTasks.listRunningServices]: 'stdout',
  },
  users: { [verifyTasks.listAccounts]: 'ansible_facts', [verifyTasks.readShells]: 'content' },
  authorized_keys: {
    [verifyTasks.listAccounts]: 'ansible_facts',
    [verifyTasks.statAuthorizedKeys]: 'results',
    [verifyTasks.readAuthorizedKeys]: 'results',
  },
  nft_tables: { [verifyTasks.listNftTables]: 'stdout' },
  packages: { [verifyTasks.listManualPackages]: 'stdout' },
};

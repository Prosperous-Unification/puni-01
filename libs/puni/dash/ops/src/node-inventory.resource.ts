import { join } from 'node:path';
import {
  type PuniCheckoutFiles,
  describeValue,
  isRecord,
  parseJson,
  requireOnlyKeys,
} from '@puni-monorepo/shared-checkout';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import type { PuniNodeInventoryResource, PuniOpsNode } from './contract';
import {
  PuniNodeInventoryInvalid,
  PuniNodeInventoryMissing,
  PuniNodeRoleNotSingle,
  PuniNodeUnknown,
  PuniTestInventoryMissing,
} from './failures';
import {
  ciHostRole,
  ciLabel,
  nodeInventoryPath,
  testInventoryFile,
  nodeNamePattern,
  type PuniNodeType,
  nodeTypes,
  rolePattern,
  sshDestinationPattern,
  typeInName,
} from './nodes';
import { playbookRoles } from './verify-inputs';

type Refuse = (problem: string, cause?: unknown) => never;

const nodeKeys = [
  'name',
  'ssh',
  'roles',
  'type',
  'test',
  'puniManagedFrom',
  'proxyRootReleased',
  'memoryGiB',
];
const utcTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;

function readString(
  value: unknown,
  pattern: RegExp,
  where: string,
  form: string,
  refuse: Refuse,
  shown: 'echoed' | 'withheld' = 'echoed',
): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    // A value that may hold an address is withheld.
    refuse(
      shown === 'echoed'
        ? `${where} is ${describeValue(value)}; expected ${form}`
        : `${where} is not ${form}`,
    );
  }
  return value;
}

function readRoles(value: unknown, where: string, refuse: Refuse): readonly string[] {
  if (!Array.isArray(value)) {
    return refuse(
      `${where} is ${describeValue(value)}; expected an array of roles, possibly empty`,
    );
  }
  const roles = value.map((role: unknown, index) =>
    readString(
      role,
      rolePattern,
      `${where}[${String(index)}]`,
      'a role: words of lower-case letters and digits joined by single hyphens',
      refuse,
    ),
  );
  const repeated = roles.find((role, index) => roles.indexOf(role) !== index);
  if (repeated !== undefined) refuse(`${where} repeats ${repeated}; each role appears once`);
  return roles;
}

function readType(
  value: unknown,
  name: string,
  where: string,
  refuse: Refuse,
): PuniNodeType | undefined {
  if (value === undefined) return undefined;
  const type = nodeTypes.find((known) => known === value);
  if (type === undefined) {
    return refuse(`${where} is ${describeValue(value)}; expected one of ${nodeTypes.join(', ')}`);
  }
  const named = typeInName(name);
  if (named !== type) {
    refuse(
      `${where} is ${type}, but the name ${name} says ${named ?? 'no type'}; a name repeats its type, as m1${type}1 does`,
    );
  }
  return type;
}

// A fact is true or absent: absent is the safe reading, so false is never written.
function readFlag(
  record: Readonly<Record<string, unknown>>,
  key: 'test' | 'proxyRootReleased',
  where: string,
  refuse: Refuse,
): boolean {
  const value = record[key];
  if (value === undefined) return false;
  if (value !== true) {
    refuse(`${where}.${key} is ${describeValue(value)}; expected true, or no ${key} key`);
  }
  return true;
}

function readTimestamp(value: unknown, where: string, refuse: Refuse): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    !utcTimestampPattern.test(value) ||
    new Date(value).toISOString() !== value.replace('Z', '.000Z')
  ) {
    return refuse(
      `${where} is ${describeValue(value)}; expected a UTC time as YYYY-MM-DDTHH:MM:SSZ, such as 2026-12-13T09:00:00Z`,
    );
  }
  return value;
}

function readMemory(value: unknown, where: string, refuse: Refuse): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return refuse(
      `${where} is ${describeValue(value)}; expected the server's memory in GiB, such as 31`,
    );
  }
  return value;
}

function readNode(value: unknown, where: string, refuse: Refuse): PuniOpsNode {
  if (!isRecord(value)) return refuse(`${where} is ${describeValue(value)}; expected an object`);
  requireOnlyKeys(value, nodeKeys, where, refuse);
  const name = readString(
    value['name'],
    nodeNamePattern,
    `${where}.name`,
    'lower-case letters, digits and hyphens, starting with a letter or digit',
    refuse,
  );
  const type = readType(value['type'], name, `${where}.type`, refuse);
  const managedFrom = readTimestamp(value['puniManagedFrom'], `${where}.puniManagedFrom`, refuse);
  const memory = readMemory(value['memoryGiB'], `${where}.memoryGiB`, refuse);
  return {
    ...(type === undefined ? {} : { type }),
    ...(readFlag(value, 'test', where, refuse) ? { test: true } : {}),
    ...(managedFrom === undefined ? {} : { puniManagedFrom: managedFrom }),
    ...(readFlag(value, 'proxyRootReleased', where, refuse) ? { proxyRootReleased: true } : {}),
    ...(memory === undefined ? {} : { memoryGiB: memory }),
    name,
    ssh: readString(
      value['ssh'],
      sshDestinationPattern,
      `${where}.ssh`,
      'an alias from your SSH configuration: letters, digits, dots, underscores and hyphens, not starting with -',
      refuse,
      'withheld',
    ),
    roles: readRoles(value['roles'], `${where}.roles`, refuse),
  };
}

function parseInventory(text: string, file: string, path: string): readonly PuniOpsNode[] {
  const refuse = refuserOf(file, path);
  const read = parseJson(text);
  if ('problem' in read) return refuse(read.problem, read.cause);
  const parsed = read.value;
  if (!isRecord(parsed)) return refuse('is not a JSON object; expected {"nodes": [...]}');
  requireOnlyKeys(parsed, ['nodes'], 'the inventory', refuse);
  const list = parsed['nodes'];
  if (!Array.isArray(list)) return refuse(`nodes is ${describeValue(list)}; expected an array`);
  const nodes = list.map((value: unknown, index) =>
    readNode(value, `nodes[${String(index)}]`, refuse),
  );
  for (const [index, node] of nodes.entries()) {
    const first = nodes.findIndex((other) => other.name === node.name);
    if (first !== index) {
      refuse(
        `nodes[${String(index)}].name ${node.name} repeats nodes[${String(first)}].name; every name is unique`,
      );
    }
  }
  return nodes;
}

export function refuserOf(file: string, path: string): Refuse {
  return (problem, cause) => {
    const details = { rule: 'ops.inventory', path, file, problem } as const;
    throw cause === undefined
      ? new PuniNodeInventoryInvalid({ details })
      : new PuniNodeInventoryInvalid({ details, cause });
  };
}

/** Where a type's playbook is, from the root of puni-01. */
const playbookPathOf = (type: string) => `infra/ansible/playbooks/${type}.yml`;

/**
 * Why the inventory may not give the label ci to a server of its `nodes`, checked before a
 * preview: its type's playbook, whose roles `rolesOfPlaybook` gives (none when it has no
 * playbook), runs no ci_host, so nothing would make CI's disk there. `undefined` when none is.
 */
export function ciHostRefusal(
  nodes: readonly PuniOpsNode[],
  rolesOfPlaybook: (type: string) => readonly string[] | undefined,
): string | undefined {
  for (const node of nodes.filter(({ roles }) => roles.includes(ciLabel))) {
    const type = node.type ?? typeInName(node.name);
    if (type === undefined) {
      return `gives ${node.name} the label ${ciLabel}, but no type, so no playbook would make CI's disk there with the role ${ciHostRole}; give it its type`;
    }
    if (!(rolesOfPlaybook(type) ?? []).includes(ciHostRole)) {
      return `gives ${node.name} the label ${ciLabel}, but ${playbookPathOf(type)} runs no role ${ciHostRole}, which makes CI's disk there; add the role to that playbook, or give the label to a server of another type`;
    }
  }
  return undefined;
}

/**
 * {@link ciHostRefusal} at `commit`, whose files `git` reads. None at a commit from before
 * ci_host, whose playbooks make no disk for CI.
 */
export function ciHostRefusalAt(
  nodes: readonly PuniOpsNode[],
  git: (...args: string[]) => string,
  commit: string,
): string | undefined {
  const isAt = (path: string) => git('ls-tree', '--name-only', commit, '--', path).trim() !== '';
  if (!isAt(`infra/ansible/roles/${ciHostRole}`)) return undefined;
  return ciHostRefusal(nodes, (type) => {
    const playbook = playbookPathOf(type);
    return isAt(playbook) ? playbookRoles(git('show', `${commit}:${playbook}`)) : undefined;
  });
}

function named(nodes: readonly PuniOpsNode[], name: string): PuniOpsNode {
  const node = nodes.find((candidate) => candidate.name === name);
  if (node === undefined) {
    throw new PuniNodeUnknown({ details: { name, known: nodes.map((known) => known.name) } });
  }
  return node;
}

export function createNodeInventory({
  fileSystem,
}: {
  readonly fileSystem: PuniFileSystem;
}): PuniNodeInventoryResource {
  const read = (files: PuniCheckoutFiles): { file: string; nodes: readonly PuniOpsNode[] } => {
    const file = join(files.root, nodeInventoryPath);
    if (files.describe(nodeInventoryPath) === 'absent') {
      throw new PuniNodeInventoryMissing({
        details: { rule: 'ops.inventory', path: nodeInventoryPath, file },
      });
    }
    return {
      file,
      nodes: parseInventory(files.readText(nodeInventoryPath), file, nodeInventoryPath),
    };
  };
  /** The test VMs' inventory, every node a test machine whose SSH alias is its name. */
  const readTestVms = (directory: string): readonly PuniOpsNode[] => {
    const file = join(directory, testInventoryFile);
    const refuse = refuserOf(file, file);
    let text: string;
    try {
      text = fileSystem.readText(file);
    } catch (cause) {
      return refuse('cannot be read', cause);
    }
    const nodes = parseInventory(text, file, file);
    for (const [index, node] of nodes.entries()) {
      const where = `nodes[${String(index)}]`;
      if (node.test !== true) {
        refuse(`${where} is not a test machine; every test VM says test: true`);
      }
      if (node.ssh !== node.name) {
        // The alias is not echoed: it may hold an address.
        refuse(`${where}.ssh is not ${node.name}; a test VM's SSH alias is its name`);
      }
    }
    return nodes;
  };
  return {
    find: (files, name) => named(read(files).nodes, name),
    list: (files) => read(files).nodes,
    listTestVms: (directory) =>
      fileSystem.exists(join(directory, testInventoryFile)) ? readTestVms(directory) : [],
    findTestVm(directory, name) {
      if (!fileSystem.exists(join(directory, testInventoryFile))) {
        const file = join(directory, testInventoryFile);
        throw new PuniTestInventoryMissing({
          details: { rule: 'ops.inventory', path: file, file },
        });
      }
      return named(readTestVms(directory), name);
    },
    findByRole(files, role) {
      const { file, nodes } = read(files);
      const holders = nodes.filter((node) => node.roles.includes(role));
      const [holder] = holders;
      if (holder === undefined || holders.length > 1) {
        throw new PuniNodeRoleNotSingle({
          details: {
            rule: 'ops.inventory',
            path: nodeInventoryPath,
            file,
            role,
            holders: holders.map((node) => node.name),
          },
        });
      }
      return holder;
    },
  };
}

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
  nodeInventoryPath,
  testInventoryFile,
  nodeNamePattern,
  type PuniNodeType,
  nodeTypes,
  rolePattern,
  sshDestinationPattern,
  typeInName,
} from './nodes';

type Refuse = (problem: string, cause?: unknown) => never;

const nodeKeys = ['name', 'ssh', 'roles', 'type', 'test'];

function readString(
  value: unknown,
  pattern: RegExp,
  where: string,
  form: string,
  refuse: Refuse,
): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    refuse(`${where} is ${describeValue(value)}; expected ${form}`);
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

/** The type of the node named `name`, which its name must repeat, or none where `value` is absent. */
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

/** Whether the node is a throwaway test machine, which changes may be applied to. */
function readTest(value: unknown, where: string, refuse: Refuse): Pick<PuniOpsNode, 'test'> {
  if (value === undefined) return {};
  if (value !== true) refuse(`${where} is ${describeValue(value)}; expected true, or no test key`);
  return { test: true };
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
  return {
    ...(type === undefined ? {} : { type }),
    ...readTest(value['test'], `${where}.test`, refuse),
    name,
    ssh: readString(
      value['ssh'],
      sshDestinationPattern,
      `${where}.ssh`,
      'an alias from your SSH configuration: letters, digits, dots, underscores and hyphens, not starting with -',
      refuse,
    ),
    roles: readRoles(value['roles'], `${where}.roles`, refuse),
  };
}

/**
 * The nodes the inventory text `text` of `file` lists: exactly `{ "nodes": [...] }`, each node
 * `name` (unique), `ssh` and `roles`, and optionally `type` and `test`. A problem names the
 * inventory as `path`.
 *
 * @throws PuniNodeInventoryInvalid naming the file and the first problem, with the node's index.
 */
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

/** The {@link Refuse} of the inventory at `file`, which a problem names as `path`. */
function refuserOf(file: string, path: string): Refuse {
  return (problem, cause) => {
    const details = { rule: 'ops.inventory', path, file, problem } as const;
    throw cause === undefined
      ? new PuniNodeInventoryInvalid({ details })
      : new PuniNodeInventoryInvalid({ details, cause });
  };
}

/** The node of `nodes` named `name`, or {@link PuniNodeUnknown} listing the names there are. */
function named(nodes: readonly PuniOpsNode[], name: string): PuniOpsNode {
  const node = nodes.find((candidate) => candidate.name === name);
  if (node === undefined) {
    throw new PuniNodeUnknown({ details: { name, known: nodes.map((known) => known.name) } });
  }
  return node;
}

/**
 * The {@link PuniNodeInventoryResource}: an inventory is read and checked on every request. The test
 * VMs' inventory is read through `fileSystem`. Every node in it must be a test machine whose SSH
 * alias is its own name, so it can never name a real server.
 */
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
  return {
    find: (files, name) => named(read(files).nodes, name),
    findTestVm(directory, name) {
      const file = join(directory, testInventoryFile);
      if (!fileSystem.exists(file)) {
        throw new PuniTestInventoryMissing({
          details: { rule: 'ops.inventory', path: file, file },
        });
      }
      const nodes = parseInventory(fileSystem.readText(file), file, file);
      const refuse = refuserOf(file, file);
      for (const [index, node] of nodes.entries()) {
        const where = `nodes[${String(index)}]`;
        if (node.test !== true) {
          refuse(`${where} is not a test machine; every test VM says test: true`);
        }
        if (node.ssh !== node.name) {
          refuse(`${where}.ssh is ${node.ssh}; a test VM's SSH alias is its name, ${node.name}`);
        }
      }
      return named(nodes, name);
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

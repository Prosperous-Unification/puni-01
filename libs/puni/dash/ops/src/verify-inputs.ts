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
  };
}

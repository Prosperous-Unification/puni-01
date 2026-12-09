import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeTypes } from './nodes';

/** The playbooks of `infra/ansible`, one for each node type, named for it. */
const playbooks = join(
  import.meta.dir,
  '..',
  '..',
  '..',
  '..',
  '..',
  'infra',
  'ansible',
  'playbooks',
);

describe('[p20] the playbooks', () => {
  test('every node type has a playbook for its hosts, and every playbook is a type', () => {
    const files = readdirSync(playbooks).filter((file) => file.endsWith('.yml'));
    expect(files.map((file) => file.replace(/\.yml$/u, '')).toSorted()).toEqual(
      [...nodeTypes].toSorted(),
    );
    for (const type of nodeTypes) {
      expect(readFileSync(join(playbooks, `${type}.yml`), 'utf8')).toContain(`hosts: ${type}\n`);
    }
  });

  test('every playbook installs guard first and changes SSH and the firewall through it last', () => {
    for (const type of nodeTypes) {
      const text = readFileSync(join(playbooks, `${type}.yml`), 'utf8');
      expect(text).toContain('  roles:\n    - guard\n');
      expect(text).toMatch(
        / {2}post_tasks:\n(?: {4}.*\n)*? {8}name: guard\n {8}tasks_from: change\n$/u,
      );
    }
  });

  test("the platform server's one inbound firewall is platform_host's; every other type keeps base's", () => {
    for (const type of nodeTypes) {
      const text = readFileSync(join(playbooks, `${type}.yml`), 'utf8');
      expect([type, text.includes('    base_inbound_firewall: false\n')]).toEqual([
        type,
        type === 'plat',
      ]);
      expect([type, text.includes('    - platform_host\n')]).toEqual([type, type === 'plat']);
    }
  });

  test('no role writes SSH, firewall, tunnel or SSH key settings, or reloads them, except through guard', () => {
    const roles = join(playbooks, '..', 'roles');
    const found = readdirSync(roles, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.yml') && !path.startsWith('guard/'))
      .flatMap((path) =>
        readFileSync(join(roles, path), 'utf8')
          .split('\n')
          .map((line, index) => ({ where: `${path}:${String(index + 1)}`, line })),
      )
      .filter(({ line }) =>
        /^\s*dest:\s*['"]?\/(?:etc\/(?:ssh\/|nftables\.conf|puni\/nftables\.d\/|wireguard\/|systemd\/system\/wg-quick)|.*authorized_keys)|authorized_key:|^\s*name:\s*(?:ssh|sshd|nftables|wg-quick@\S*)\s*$/u.test(
          line,
        ),
      );
    expect(found.map(({ where, line }) => `${where}: ${line.trim()}`)).toEqual([]);
  });

  test('no apt task refreshes its package lists in a preview, which would change the node', () => {
    const roles = join(playbooks, '..', 'roles');
    const lines = readdirSync(roles, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.yml'))
      .flatMap((path) => readFileSync(join(roles, path), 'utf8').split('\n'))
      .filter((line) => /^\s*update_cache:/u.test(line));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.trim()).toBe("update_cache: '{{ not ansible_check_mode }}'");
    }
  });
});

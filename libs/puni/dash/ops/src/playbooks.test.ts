import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeTypes } from './nodes';

/** The lines of the task a line is in: from its `- name:` to the next task's. */
function taskAround(lines: readonly string[], index: number): readonly string[] {
  const starts = (line: string): boolean => /^\s*- name:/u.test(line);
  let first = index;
  while (first > 0 && !starts(lines[first] ?? '')) first -= 1;
  let end = index + 1;
  while (end < lines.length && !starts(lines[end] ?? '')) end += 1;
  return lines.slice(first, end);
}

/** A `systemd_service` task that only reads a service's state: it sets none of it. */
function readsServiceOnly(task: readonly string[]): boolean {
  return (
    task.some((line) => /^\s*ansible\.builtin\.systemd_service:\s*$/u.test(line)) &&
    !task.some((line) =>
      /^\s*(?:state|enabled|masked|daemon_reload|daemon_reexec|force):/u.test(line),
    )
  );
}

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

  test('no role limits who may log in with AllowUsers, which only the owner sets', () => {
    const roles = join(playbooks, '..', 'roles');
    const hits = readdirSync(roles, { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.(?:yml|j2)$/u.test(path))
      .filter((path) => /^\s*AllowUsers\b/imu.test(readFileSync(join(roles, path), 'utf8')));
    expect(hits).toEqual([]);
  });

  test('the bastion limits new SSH per source alike for IPv4 and IPv6, and admits only within the limit', () => {
    const table = readFileSync(
      join(playbooks, '..', 'roles', 'bastion', 'templates', 'bastion.nft.j2'),
      'utf8',
    );
    for (const [set, source] of [
      ['ssh_sources_v4', 'ip saddr'],
      ['ssh_sources_v6', 'ip6 saddr & ffff:ffff:ffff:ffff::'],
    ] as const) {
      expect(table).toContain(
        `update @${set} { ${source} limit rate 60/minute burst 20 packets } accept`,
      );
    }
    // Any other accept of new SSH would admit a source the limit refused, or one a full set left out.
    const rules = table.split('\n').filter((line) => /tcp dport/u.test(line));
    expect(rules.length).toBe(2);
  });

  test('the bastion alone reboots itself after an upgrade', () => {
    const rebooting = [...nodeTypes].filter((type) =>
      /^\s*base_auto_reboot: true$/mu.test(readFileSync(join(playbooks, `${type}.yml`), 'utf8')),
    );
    expect(rebooting).toEqual(['bast']);
    const defaults = readFileSync(
      join(playbooks, '..', 'roles', 'base', 'defaults', 'main.yml'),
      'utf8',
    );
    expect(defaults).toMatch(/^base_auto_reboot: false$/mu);
  });

  test('a DHCP reply is admitted over IPv4 alone', () => {
    const roles = join(playbooks, '..', 'roles');
    for (const file of ['base/templates/nftables.conf.j2', 'bastion/templates/bastion.nft.j2']) {
      const rules = readFileSync(join(roles, file), 'utf8')
        .split('\n')
        .filter((line) => /udp sport 67/u.test(line));
      expect(rules).toEqual(['    meta nfproto ipv4 udp sport 67 udp dport 68 accept']);
    }
  });

  test("the bastion's hand table goes only with the bastion's own, in the one load guard makes", () => {
    const roles = join(playbooks, '..', 'roles');
    const mentions = (file: string) =>
      readFileSync(join(roles, file), 'utf8')
        .split('\n')
        .filter((line) => /^\s*(?:table|delete table|destroy table) inet filter\b/u.test(line));
    expect(mentions('base/templates/nftables.conf.j2')).toEqual([]);
    expect(mentions('bastion/templates/bastion.nft.j2')).toEqual([
      'table inet filter',
      'delete table inet filter',
    ]);
  });

  test("only the bastion's change owns a table besides puni's: the hand-made one its file deletes", () => {
    const roles = join(playbooks, '..', 'roles');
    const owners = readdirSync(roles, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.yml'))
      .flatMap((path) =>
        readFileSync(join(roles, path), 'utf8')
          .split('\n')
          .filter((line) => /^[a-z0-9_]+_guard_tables:/u.test(line))
          .map((line) => `${path}: ${line}`),
      );
    expect(owners).toEqual(['bastion/defaults/main.yml: bastion_guard_tables: [inet filter]']);
  });

  test('guard has SSH come up under the old firewall before it loads the new one', () => {
    const guard = readFileSync(
      join(playbooks, '..', 'roles', 'guard', 'files', 'puni-guard'),
      'utf8',
    );
    const ssh = guard.indexOf('    apply_ssh "$listeners"');
    const firewall = guard.indexOf('[ -n "$failed" ] || load_firewall ||');
    expect(ssh).toBeGreaterThan(0);
    expect(firewall).toBeGreaterThan(ssh);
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

  test('a systemd_service task that reads a service alone is told from one that sets it', () => {
    const task = (...extra: string[]): string[] => [
      '- name: The tunnel',
      '  ansible.builtin.systemd_service:',
      '    name: wg-quick@wg0',
      ...extra,
    ];
    expect(readsServiceOnly(task('  register: x'))).toBe(true);
    for (const key of ['state: stopped', 'enabled: false', 'masked: true', 'daemon_reload: true']) {
      expect([key, readsServiceOnly(task(`    ${key}`))]).toEqual([key, false]);
    }
    expect(readsServiceOnly(['- name: x', '  ansible.builtin.command: systemctl stop ssh'])).toBe(
      false,
    );
    expect(taskAround(['- name: a', '  x: 1', '- name: b', '  y: 2'], 3)).toEqual([
      '- name: b',
      '  y: 2',
    ]);
  });

  test('no role writes SSH, firewall, tunnel or SSH key settings, or reloads them, except through guard', () => {
    const roles = join(playbooks, '..', 'roles');
    const found = readdirSync(roles, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.yml') && !path.startsWith('guard/'))
      .flatMap((path) => {
        const lines = readFileSync(join(roles, path), 'utf8').split('\n');
        return lines.map((line, index) => ({
          where: `${path}:${String(index + 1)}`,
          line,
          task: taskAround(lines, index),
        }));
      })
      .filter(
        ({ line, task }) =>
          /^\s*(?:dest|path):\s*['"]?\/(?:etc\/(?:ssh\/|nftables\.conf|puni\/nftables\.d\/|wireguard\/|systemd\/system\/wg-quick)|.*authorized_keys)|authorized_key:|^\s*name:\s*(?:ssh|sshd|nftables|wg-quick@\S*)\s*$/u.test(
            line,
          ) && !readsServiceOnly(task),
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

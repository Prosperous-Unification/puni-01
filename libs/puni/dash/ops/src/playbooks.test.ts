import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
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

/**
 * The lines of a role file that write SSH, firewall, tunnel or SSH key settings, or set the
 * services that carry them, as `PATH:LINE: text`. A task that names such a service only to read
 * it (no state, enabled or masked beside the name) sets nothing.
 */
function outsideGuard(path: string, text: string): string[] {
  const lines = text.split('\n');
  const indent = (line: string) => line.length - line.trimStart().length;
  const setsService = (index: number) => {
    const depth = indent(lines[index] ?? '');
    // The lines beside it in the same mapping, read outwards until one less indented.
    const beside = (outwards: readonly string[]) => {
      const end = outwards.findIndex((line) => line.trim() !== '' && indent(line) < depth);
      return end === -1 ? outwards : outwards.slice(0, end);
    };
    return [...beside(lines.slice(index + 1)), ...beside(lines.slice(0, index).toReversed())].some(
      (line) => /^\s*(?:state|enabled|masked):/u.test(line),
    );
  };
  return lines.flatMap((line, index) => {
    const writes =
      /^\s*dest:\s*['"]?\/(?:etc\/(?:ssh\/|nftables\.conf|puni\/nftables\.d\/|wireguard\/|systemd\/system\/wg-quick)|.*authorized_keys)|authorized_key:/u.test(
        line,
      );
    const names = /^\s*name:\s*(?:ssh|sshd|nftables|wg-quick@\S*)\s*$/u.test(line);
    return writes || (names && setsService(index))
      ? [`${path}:${String(index + 1)}: ${line.trim()}`]
      : [];
  });
}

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
      .flatMap((path) => outsideGuard(path, readFileSync(join(roles, path), 'utf8')));
    expect(found).toEqual([]);
  });

  test('a task naming such a service counts only when it sets the service', () => {
    const task = (setting: string) =>
      `- name: A task\n  ansible.builtin.systemd_service:\n    name: wg-quick@wg0\n${setting}  register: seen\n`;
    expect(outsideGuard('r.yml', task(''))).toEqual([]);
    expect(outsideGuard('r.yml', task('    state: started\n'))).toEqual([
      'r.yml:3: name: wg-quick@wg0',
    ]);
    expect(outsideGuard('r.yml', task('    enabled: true\n'))).toEqual([
      'r.yml:3: name: wg-quick@wg0',
    ]);
    expect(
      outsideGuard('r.yml', '- ansible.builtin.service:\n    state: reloaded\n    name: sshd\n'),
    ).toEqual(['r.yml:3: name: sshd']);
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

  // agentgateway refuses a configuration that names $OPENROUTER_API_KEY when its environment lacks
  // it, as the check does, which runs without the service's environment file.
  test("agentgateway's configuration check runs with the OpenRouter key's variable set", () => {
    const tasks: unknown = parse(
      readFileSync(join(playbooks, '..', 'roles', 'agentgateway', 'tasks', 'main.yml'), 'utf8'),
    );
    const written = (Array.isArray(tasks) ? tasks : []).find(
      (task: { 'ansible.builtin.template'?: { dest?: string } }) =>
        task['ansible.builtin.template']?.dest === '/etc/agentgateway/config.yaml',
    ) as { 'ansible.builtin.template': { validate: string } } | undefined;
    expect(written?.['ansible.builtin.template'].validate).toMatch(
      /^env OPENROUTER_API_KEY=\S+ \/usr\/local\/bin\/agentgateway -f %s --validate-only$/u,
    );
  });

  // agentgateway refuses `keys:` with nothing under it; with no profile it must read `keys: []`.
  test("agentgateway's keys are a list when no profile is given", () => {
    const template = readFileSync(
      join(playbooks, '..', 'roles', 'agentgateway', 'templates', 'config.yaml.j2'),
      'utf8',
    );
    const apiKey = /^ {4}apiKey:\n[\s\S]*?(?=^ {2}models:)/mu.exec(template)?.[0] ?? '';
    // The profiles' loop as Jinja renders it over no profiles: only its else branch, if any.
    const rendered = apiKey.replace(
      /^\{% for profile in agentgateway_profiles %\}\n[\s\S]*?(?:^\{% else %\}\n([\s\S]*?))?^\{% endfor %\}\n/mu,
      (_, otherwise: string | undefined) => otherwise ?? '',
    );
    expect(rendered).not.toContain('{%');
    expect(parse(rendered)).toEqual({ apiKey: { mode: 'strict', keys: [] } });
  });
});

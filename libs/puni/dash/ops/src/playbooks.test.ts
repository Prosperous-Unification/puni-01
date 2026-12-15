import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, isScalar, LineCounter, parse, parseDocument, visit } from 'yaml';
import { nodeTypes } from './nodes';
import { onlyRolesVar } from './play-guards';
import { playbookRoles } from './verify-inputs';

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
 * services that carry them, as `PATH:LINE: text`. Ansible merges a task's `args` under its module's
 * arguments, so a name or setting may come from either; one that names such a service only to read
 * it (no state, enabled or masked) sets nothing.
 */
function outsideGuard(path: string, text: string): string[] {
  const lines = text.split('\n');
  const counter = new LineCounter();
  const document = parseDocument(text, { lineCounter: counter });
  const setters = new Set<number>();
  const service = /^(?:ssh|sshd|nftables|wg-quick@\S*)$/u;
  visit(document, {
    Map(_, task) {
      const args = task.get('args');
      const extra = isMap(args) ? args : undefined;
      for (const pair of task.items) {
        if (isScalar(pair.key) && pair.key.value === 'args') continue;
        // A module with nothing under it, its arguments all in `args`, is an empty mapping.
        const empty = pair.value === null || (isScalar(pair.value) && pair.value.value === null);
        const module = isMap(pair.value) ? pair.value : undefined;
        if (module === undefined && !empty) continue;
        const name =
          module?.has('name') === true ? module.get('name', true) : extra?.get('name', true);
        if (!isScalar(name) || !service.test(String(name.value))) continue;
        const sets = ['state', 'enabled', 'masked'].some(
          (key) => module?.has(key) === true || extra?.has(key) === true,
        );
        if (sets && name.range !== undefined && name.range !== null) {
          setters.add(counter.linePos(name.range[0]).line - 1);
        }
      }
    },
  });
  return lines.flatMap((line, index) =>
    setters.has(index) ||
    /^\s*dest:\s*['"]?\/(?:etc\/(?:ssh\/|nftables\.conf|puni\/nftables\.d\/|wireguard\/|systemd\/system\/wg-quick)|.*authorized_keys)|authorized_key:/u.test(
      line,
    )
      ? [`${path}:${String(index + 1)}: ${line.trim()}`]
      : [],
  );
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
      join(playbooks, '..', 'roles', 'guard', 'files', 'puni-guard.bash'),
      'utf8',
    );
    const ssh = guard.indexOf('    apply_ssh "$listeners"');
    const firewall = guard.indexOf('[ -n "$failed" ] || load_firewall ||');
    expect(ssh).toBeGreaterThan(0);
    expect(firewall).toBeGreaterThan(ssh);
  });

  test("a preview of a node without guard reads no field of guard's skipped SSH read", () => {
    // Ansible renders an assert's message even when it holds; the read is skipped on a node whose
    // guard the play installs, and a skipped result has none of the read's fields.
    const change = readFileSync(
      join(playbooks, '..', 'roles', 'guard', 'tasks', 'change.yml'),
      'utf8',
    );
    const uses = [...change.matchAll(/__guard_ssh\.(\w+)(\s*\|\s*default\()?/gu)];
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.filter((use) => use[2] === undefined).map((use) => use[0])).toEqual([]);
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

  test(`every role but guard, base and plat's platform_host runs only when ${onlyRolesVar} names it`, () => {
    const gate = (role: string) => `${onlyRolesVar} is not defined or ${role} in ${onlyRolesVar}`;
    const modules = [
      'ansible.builtin.include_role',
      'ansible.builtin.import_role',
      'include_role',
      'import_role',
    ];
    for (const type of nodeTypes) {
      const always = ['guard', 'base', ...(type === 'plat' ? ['platform_host'] : [])];
      const found: string[] = [];
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) {
          for (const entry of value) walk(entry);
          return;
        }
        if (typeof value !== 'object' || value === null) return;
        const entry = value as Record<string, unknown>;
        for (const role of Array.isArray(entry['roles']) ? (entry['roles'] as unknown[]) : []) {
          const named = typeof role === 'string' ? { role } : (role as Record<string, unknown>);
          const name = String(named['role']);
          if (!always.includes(name)) {
            found.push(`${name}: ${String(named['when'] === gate(`'${name}'`))}`);
          }
        }
        for (const module of modules) {
          const included = entry[module] as Record<string, unknown> | undefined;
          if (included === undefined || always.includes(String(included['name']))) continue;
          const name = String(included['name']);
          const role = /\{\{\s*item\s*\}\}/u.test(name) ? 'item' : `'${name}'`;
          found.push(`${name}: ${String(entry['when'] === gate(role))}`);
        }
        for (const [key, inner] of Object.entries(entry)) if (key !== 'roles') walk(inner);
      };
      walk(parse(readFileSync(join(playbooks, `${type}.yml`), 'utf8')) as unknown);
      expect({ type, found: found.filter((one) => !one.endsWith(': true')) }).toEqual({
        type,
        found: [],
      });
      expect({ type, some: found.length > 0 }).toEqual({ type, some: true });
    }
  });

  test("the platform server installs Argo CD after k3s, and its guard's revert outlasts Argo CD's waits", () => {
    const text = readFileSync(join(playbooks, 'plat.yml'), 'utf8');
    const roles = playbookRoles(text);
    expect(roles.indexOf('argocd')).toBeGreaterThan(roles.indexOf('k3s_server'));
    // The change to SSH and the firewall is confirmed after the play: its revert must not come
    // while Argo CD's first install waits for its definitions, its workloads and its viewer.
    const vars = (parse(text) as { vars: { guard_timeout: number } }[])[0]?.vars;
    const defaults = parse(
      readFileSync(join(playbooks, '..', 'roles', 'argocd', 'defaults', 'main.yml'), 'utf8'),
    ) as { argocd_timeout: number };
    expect(vars?.guard_timeout ?? 0).toBeGreaterThanOrEqual(2 * defaults.argocd_timeout);
  });

  test("the platform server's one inbound firewall is platform_host's; every other type keeps base's", () => {
    for (const type of nodeTypes) {
      const text = readFileSync(join(playbooks, `${type}.yml`), 'utf8');
      expect([type, text.includes('    base_inbound_firewall: false\n')]).toEqual([
        type,
        type === 'plat',
      ]);
      expect([type, playbookRoles(text).includes('platform_host')]).toEqual([
        type,
        type === 'plat',
      ]);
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
    // Ansible merges a task's `args` into its module's arguments.
    expect(
      outsideGuard(
        'r.yml',
        '- name: A task\n  ansible.builtin.systemd_service:\n    name: sshd\n  args:\n    state: restarted\n',
      ),
    ).toEqual(['r.yml:3: name: sshd']);
    // The name may come from `args` too; the module's own arguments win over them.
    expect(
      outsideGuard(
        'r.yml',
        '- name: A task\n  ansible.builtin.systemd_service:\n    state: restarted\n  args:\n    name: sshd\n',
      ),
    ).toEqual(['r.yml:5: name: sshd']);
    expect(
      outsideGuard(
        'r.yml',
        '- name: A task\n  ansible.builtin.systemd_service:\n    name: chrony\n    state: restarted\n  args:\n    name: sshd\n',
      ),
    ).toEqual([]);
    // A module with nothing under it takes all its arguments from `args`.
    expect(
      outsideGuard(
        'r.yml',
        '- name: A task\n  ansible.builtin.systemd_service:\n  args:\n    name: sshd\n    state: restarted\n',
      ),
    ).toEqual(['r.yml:4: name: sshd']);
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

  // A preview runs the playbook with become, gathering facts before any task: facts the node computes
  // itself (facts.d executables, facter, ohai) would run its own programs as root, in check mode too.
  test("every play gathers no fact by running the node's own programs", () => {
    for (const type of nodeTypes) {
      const plays: unknown = parse(readFileSync(join(playbooks, `${type}.yml`), 'utf8'));
      for (const play of Array.isArray(plays) ? plays : []) {
        expect({ type, subset: (play as { gather_subset?: unknown }).gather_subset }).toEqual({
          type,
          subset: ['all', '!local', '!facter', '!ohai'],
        });
      }
    }
  });

  // dpkg says `hold ok installed` of a held package: it is installed, and a preview must say so.
  test('a preview counts a held package as installed', () => {
    const status = 'Package: lnav\nStatus: hold ok installed\nVersion: 1\n';
    for (const [role, name] of [
      ['base', 'lnav'],
      ['otel_collector', 'otelcol-contrib'],
    ] as const) {
      const text = readFileSync(join(playbooks, '..', 'roles', role, 'tasks', 'main.yml'), 'utf8');
      const pattern = /regex_findall\('(\^Package: [^']+)'/u.exec(text)?.[1] ?? '';
      expect({ role, found: new RegExp(pattern, 'mu').test(status.replace('lnav', name)) }).toEqual(
        {
          role,
          found: true,
        },
      );
    }
  });

  // Reading a FIFO waits for a writer: a preview must read only regular key files.
  test("bastion's preview reads only the regular key files it finds, as sshd follows them", () => {
    const text = readFileSync(
      join(playbooks, '..', 'roles', 'bastion', 'tasks', 'main.yml'),
      'utf8',
    );
    expect(text).toContain(
      "loop: \"{{ __bastion_key_files.results | selectattr('stat.exists') | selectattr('stat.isreg') | list }}\"",
    );
    expect(text).toContain(
      "loop: \"{{ __bastion_forward_files.results | selectattr('stat.exists') | selectattr('stat.isreg') | list }}\"",
    );
    expect(text).toMatch(
      /Find the SSH key files of every account but the jump user\n[^-]*follow: true/u,
    );
  });

  // The copy module refuses content that renders empty ("src (or content) is required"; a literal
  // '' passes), so a file written from a list must still hold something when the list is empty.
  test('every file a role copies from inline content holds a line outside its loops', () => {
    const roles = join(playbooks, '..', 'roles');
    const bare = readdirSync(roles, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.yml'))
      .flatMap((path) => {
        const tasks: unknown = parse(readFileSync(join(roles, path), 'utf8'));
        return (Array.isArray(tasks) ? tasks : []).flatMap(
          (task: { 'ansible.builtin.copy'?: { dest?: string; content?: unknown } }) => {
            const copy = task['ansible.builtin.copy'];
            if (typeof copy?.content !== 'string' || !copy.content.includes('{% for')) return [];
            const outside = copy.content.replace(/\{% for [\s\S]*?\{% endfor %\}/gu, '').trim();
            return outside === '' ? [`${path}: ${String(copy.dest)}`] : [];
          },
        );
      });
    expect(bare).toEqual([]);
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
      /^env OPENROUTER_API_KEY=stand-in \/usr\/local\/bin\/agentgateway -f %s --validate-only$/u,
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

  // Handlers run even after a play failed (force_handlers), so a forced restart of a held service
  // could start it again behind the firewall a revert put back.
  test("each handler that restarts a held service runs guard's check first", () => {
    interface Handler {
      readonly name?: string;
      readonly listen?: string;
      readonly 'ansible.builtin.include_tasks'?: string;
    }
    for (const role of [
      'otel_collector',
      'gateway_collectors',
      'agentgateway',
      'caddy',
      'k3s_server',
    ]) {
      const handlers = parse(
        readFileSync(join(playbooks, '..', 'roles', role, 'handlers', 'main.yml'), 'utf8'),
      ) as Handler[];
      const restart = handlers.findIndex((handler) => handler.name?.startsWith('Restart') === true);
      const check = handlers.findIndex(
        (handler) =>
          handler['ansible.builtin.include_tasks'] ===
            '{{ role_path }}/../guard/tasks/applying.yml' &&
          handler.listen === handlers[restart]?.name,
      );
      expect([role, restart >= 0 && check >= 0 && check < restart]).toEqual([role, true]);
    }
  });

  describe('the agentproxy play', () => {
    interface Task {
      readonly loop?: readonly string[];
      readonly 'ansible.builtin.include_role'?: {
        readonly name: string;
        readonly tasks_from?: string;
      };
    }
    interface Play {
      readonly vars: Record<string, unknown>;
      readonly roles?: readonly (string | { readonly role: string })[];
      readonly tasks?: readonly Task[];
    }
    const play = (): Play => {
      const plays = parse(readFileSync(join(playbooks, 'agentproxy.yml'), 'utf8')) as Play[];
      const first = plays[0];
      if (first === undefined) throw new Error('agentproxy.yml holds no play');
      return first;
    };
    // Each included role, as ROLE or ROLE/TASKS_FROM, in the order the play runs them.
    const included = (tasks: readonly Task[]): string[] =>
      tasks.flatMap((task) => {
        const include = task['ansible.builtin.include_role'];
        if (include === undefined) return [];
        const names = include.name === '{{ item }}' ? (task.loop ?? []) : [include.name];
        return names.map((name) =>
          include.tasks_from === undefined ? name : `${name}/${include.tasks_from}`,
        );
      });

    test('changes the firewall before any role that starts a service, and holds each of them', () => {
      const { roles = [], tasks = [], vars } = play();
      expect(roles.map((role) => (typeof role === 'string' ? role : role.role))).toEqual([
        'guard',
        'base',
        'tools',
      ]);
      const order = included(tasks);
      const change = order.indexOf('guard/change');
      expect(change).toBeGreaterThan(-1);
      expect(order.slice(0, change).toSorted()).toEqual([
        'agent_proxy/firewall',
        'agentgateway/user',
        'caddy/user',
        'clawpatrol/user',
        'gateway_collectors/firewall',
      ]);
      // Each start comes after a check that the change still waits, the handlers' too.
      expect(order.slice(change + 1)).toEqual([
        'guard/applying',
        'otel_collector',
        'clawpatrol',
        'gateway_collectors',
        'agentgateway',
        'caddy',
        'agent_proxy',
        'guard/applying',
      ]);
      expect(tasks.at(-1)).toHaveProperty(['ansible.builtin.meta'], 'flush_handlers');
      expect(vars['agentproxy_guard_held']).toEqual([
        'otelcol-contrib.service',
        'otelcol-first.service',
        'otelcol-platform.service',
        'agentgateway.service',
        'caddy.service',
        'clawpatrol.service',
      ]);
      // The time service's allow is staged, so guard restarts it, and a revert from the old one.
      expect(vars['agentproxy_guard_units']).toEqual([
        'chrony.service started enabled /etc/chrony/conf.d/puni-agent-host.conf',
      ]);
    });

    test('serves no HTTP/3, whose UDP port 443 the TCP limit would miss', () => {
      expect(play().vars['caddy_http3']).toBe(false);
    });

    test('admits SSH from the bastion only, and each collector from its senders only', () => {
      const { vars } = play();
      expect(vars['base_ssh_from']).toEqual(['{{ agent_proxy_bastion_address }}']);
      expect(vars['base_open_tcp_ports']).toBeUndefined();
      const from =
        "{{ gateway_collectors_senders | default([]) | map(attribute='address') | list }}";
      expect(vars['base_open_ports_from']).toEqual(
        expect.arrayContaining([
          { protocol: 'tcp', port: 4328, from },
          { protocol: 'tcp', port: 4338, from },
        ]),
      );
    });
  });
});

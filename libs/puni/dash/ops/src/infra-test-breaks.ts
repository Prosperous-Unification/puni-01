import type { PuniNodeType } from './nodes';
import { caseIdIn } from './case-roles';
import type { PuniCaseFile, PuniProbe, PuniVerifyCase } from './verify-cases';

/** The most breaks one batch holds: a batch that falls back reruns each of them alone. */
export const largestBatch = 8;

/**
 * What a break or probe says that reaches the test's own way in or restarts what serves it: SSH
 * (sshd, its keys and drop-ins), the firewall (nft, nftables, iptables), WireGuard, the network
 * itself (ip, netplan, networkd, networking, resolv, sysctl), and a reboot.
 */
const reachesTheWayIn =
  /ssh|nft|iptables|wireguard|\bwg(?:-quick)?\b|\bip\s+(?:-\S+\s+)*(?:l|link|a|addr|address|r|route)\b|netplan|networkd|networking|resolv|sysctl|(?:^|[;&|(]\s*|systemctl\s+)(?:reboot|shutdown|poweroff|halt|kexec)\b/u;

/**
 * Why a case's break runs alone, or undefined when it may share a batch: its case file says
 * `break_alone: true`, its probe reads SSH or the firewall, or its break touches what
 * {@link reachesTheWayIn} names.
 */
export function aloneBecause(one: PuniVerifyCase): string | undefined {
  if (one.breakAlone === true) return 'its case file says break_alone';
  if (one.probe.kind === 'sshd' || one.probe.kind === 'nft') {
    return `it probes ${one.probe.kind === 'sshd' ? 'SSH' : 'the firewall'}`;
  }
  if (one.break !== undefined && reachesTheWayIn.test(one.break)) {
    return 'its break touches SSH, the firewall, the network or a reboot';
  }
  return undefined;
}

const pathPattern = /(?:^|[\s'"=>(])(\/[^\s'";&|()]+)/gu;
const unitPattern = /[\w@-]+(?:\.[\w@-]+)*\.(?:service|socket|timer|path|mount)\b/gu;
const userCommand = /\b(?:usermod|userdel|chsh|gpasswd)\b[^;&|]*\s([a-z_][\w-]*)\s*(?:$|[;&|])/gu;
const packageCommand = /\bapt-get\s+(?:-\S+\s+)*(?:remove|purge)\s+(?:-\S+\s+)*([\w.+-]+)/gu;

const isTemplate = (text: string) => text.includes('{{');

/** The literal values of a probe: a template names nothing here. */
function probeTargets(probe: PuniProbe): string[] {
  switch (probe.kind) {
    case 'file':
      return [probe.path];
    case 'service':
      return [/\.[a-z]+$/u.test(probe.unit) ? probe.unit : `${probe.unit}.service`];
    case 'user':
      return [`user:${probe.name}`];
    case 'package':
      return [`package:${probe.name}`];
    case 'command':
      return probe.argv.flatMap((arg) => [...textTargets(arg)]);
    case 'sshd':
    case 'nft':
    case 'port':
      // SSH and the firewall run alone; a port names an address, which no break names.
      return [];
  }
}

/** The paths and units a shell text names, and the users and packages it changes. */
function textTargets(text: string): Set<string> {
  const found = new Set<string>();
  for (const [, path] of text.matchAll(pathPattern)) if (path !== undefined) found.add(path);
  for (const [unit] of text.matchAll(unitPattern)) found.add(unit);
  for (const [, user] of text.matchAll(userCommand))
    if (user !== undefined) found.add(`user:${user}`);
  for (const [, name] of text.matchAll(packageCommand)) {
    if (name !== undefined) found.add(`package:${name}`);
  }
  return found;
}

/**
 * What a case's break and probe name: absolute paths, systemd units, `user:NAME` and
 * `package:NAME`. Two cases whose targets meet never share a batch. A template names nothing,
 * and a break reaching past what it names is what `break_alone` is for.
 */
export function targetsOf(one: PuniVerifyCase): ReadonlySet<string> {
  const found = one.break === undefined ? new Set<string>() : textTargets(one.break);
  for (const target of probeTargets(one.probe)) if (!isTemplate(target)) found.add(target);
  return found;
}

/** A path cut at its first wildcard, so a glob meets every path under it. */
const stem = (path: string) => {
  const star = path.search(/[*?[]/u);
  return star === -1 ? path : path.slice(0, star);
};

/** Whether two targets are one, or a path lies under the other, or under a glob's stem. */
function meet(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a.startsWith('/') || !b.startsWith('/')) return false;
  const covers = (outer: string, inner: string) => {
    const cut = stem(outer);
    if (cut !== outer) return stem(inner).startsWith(cut) || cut.startsWith(stem(inner));
    return inner.startsWith(`${outer}/`);
  };
  return covers(a, b) || covers(b, a);
}

/** The name of what a unit, user or package target is, as `caddy` of `caddy.service`. */
function nameOf(target: string): string | undefined {
  if (target.startsWith('/')) return undefined;
  const bare = target.replace(/^(?:user|package):/u, '');
  return bare.replace(/\.(?:service|socket|timer|path|mount)$/u, '').replace(/@$/u, '');
}

/** Whether a path has a segment that is `name`, or begins with it and a dot. */
const pathNames = (path: string, name: string) =>
  path.split('/').some((segment) => segment === name || segment.startsWith(`${name}.`));

/**
 * Whether two cases' targets meet: one target, a path under another, or one thing by name, as
 * `k3s.service`, the user `caddy` or a package, beside a path one of whose segments is its name
 * (`/etc/rancher/k3s/config.yaml`, `/usr/local/bin/k3s`).
 */
function targetsMeet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const one of a) {
    for (const other of b) {
      if (meet(one, other)) return true;
      const [x, y] = [nameOf(one), nameOf(other)];
      if (x !== undefined && (x === y || (y === undefined && pathNames(other, x)))) return true;
      if (y !== undefined && x === undefined && pathNames(one, y)) return true;
    }
  }
  return false;
}

/** The roles of `roles` that name a case, by its id or an id prefix. */
function rolesOf(id: string, roles: Readonly<Record<string, readonly string[]>>): Set<string> {
  return new Set(
    Object.entries(roles)
      .filter(([, prefixes]) => prefixes.some((prefix) => caseIdIn(id, prefix)))
      .map(([role]) => role),
  );
}

/**
 * The cases with breaks, in batches whose breaks `puni dash ops test` runs together: one verify
 * must then fail on exactly the batch's cases, and one apply repair them all. A case runs alone
 * (a batch of one) when {@link aloneBecause} says so; others join the first batch, in file order,
 * that holds fewer than {@link largestBatch}, no case of a role of theirs (`roles`, as the case
 * files say: a role's handlers restart what it serves, so its apply could repair one case only by
 * the break of another), and no case whose {@link targetsOf} meet theirs.
 * A batch whose verify fails on other cases, or on fewer, is rerun one break at a time.
 *
 * What a batch cannot tell is a break whose own effect is nil while a batch-mate's fails its case
 * by a way neither names: what keeps such breaks apart is that rule, so a break that reaches past
 * the paths, units and roles it names says `break_alone`.
 */
export function breakBatches<Case extends PuniVerifyCase>(
  cases: readonly Case[],
  roles: Readonly<Record<string, readonly string[]>>,
): readonly (readonly Case[])[] {
  const batches: { readonly alone: boolean; readonly cases: Case[] }[] = [];
  const apart = (one: Case, other: Case) => {
    const mine = rolesOf(one.id, roles);
    return (
      ![...rolesOf(other.id, roles)].some((role) => mine.has(role)) &&
      !targetsMeet(targetsOf(other), targetsOf(one))
    );
  };
  for (const one of cases) {
    if (one.break === undefined) continue;
    if (aloneBecause(one) !== undefined) {
      batches.push({ alone: true, cases: [one] });
      continue;
    }
    const open = batches.find(
      (batch) =>
        !batch.alone &&
        batch.cases.length < largestBatch &&
        batch.cases.every((other) => apart(one, other)),
    );
    if (open === undefined) batches.push({ alone: false, cases: [one] });
    else open.cases.push(one);
  }
  return batches.map((batch) => batch.cases);
}

/** The breaks a quick test runs: every case, or those of the roles a change touched. */
export type PuniQuickBreaks =
  | { readonly every: true; readonly why: string }
  | { readonly every: false; readonly ids: ReadonlySet<string>; readonly roles: readonly string[] };

/**
 * The cases of `type` a quick test breaks, from the paths under `infra/ansible` that changed
 * since the last passing full test of the type: a file under `roles/R/` selects the cases the
 * joined case file's `roles` names for R; the type's own playbook, its own or the common tests,
 * and any other file but another type's playbook or tests select every case.
 */
export function quickBreaks(
  file: PuniCaseFile,
  type: PuniNodeType,
  changed: readonly string[],
  types: readonly PuniNodeType[],
): PuniQuickBreaks {
  const roles = new Set<string>();
  for (const path of changed) {
    const role = /^roles\/([^/]+)\//u.exec(path)?.[1];
    if (role !== undefined) {
      roles.add(role);
      continue;
    }
    const playbook = /^playbooks\/([^/]+)\.yml$/u.exec(path)?.[1];
    const tests = /^tests\/([^/]+)\//u.exec(path)?.[1];
    const other = playbook ?? tests;
    if (other !== undefined && other !== type && (types as readonly string[]).includes(other)) {
      continue;
    }
    return { every: true, why: `${path} changed` };
  }
  const named = [...roles].filter((role) => role in file.roles).sort();
  const prefixes = named.flatMap((role) => file.roles[role] ?? []);
  const ids = new Set(
    file.cases
      .filter((one) => prefixes.some((prefix) => caseIdIn(one.id, prefix)))
      .map((one) => one.id),
  );
  return { every: false, ids, roles: named };
}

import { puniExitCodes } from '@puni-monorepo/shared-command';
import {
  argument,
  choice,
  constant,
  message,
  object,
  option,
  optional,
  string,
  withDefault,
} from '@optique/core';
import type { PuniOpsCommandBindings, PuniOpsVerifyOutcome } from './contract';

export const opsVerifyParser = object({
  kind: constant('dash ops node verify'),
  node: argument(string({ metavar: 'NODE' }), {
    description: message`The node, by its name in its inventory.`,
  }),
  inventory: withDefault(
    option('--inventory', choice(['records', 'test-vms'] as const, { metavar: 'INVENTORY' }), {
      description: message`Name the node from the records repository's inventory (the default), or from the test VMs' one, which puni dash ops vm up writes.`,
    }),
    'records' as const,
  ),
  vars: optional(
    option('--vars', string({ metavar: 'FILE' }), {
      description: message`A JSON file of extra Ansible variables, as converge takes: the values the cases name.`,
    }),
  ),
  json: option('--json', { description: message`Print the verdict as JSON.` }),
});

// Loopback, any and documentation addresses say nothing of a real node.
const keptAddress = /^(?:127\.|0\.0\.0\.0$|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/u;

/**
 * Text with every IPv4 and IPv6 address a real node could have put as `<address>`: what verify
 * prints never holds one. Ansible's whole output, in a private file, keeps them.
 */
export function withoutAddresses(text: string): string {
  return (
    text
      // A case's pattern holds an address with its dots escaped; a unit's name may hold one
      // right after `_` or `.`.
      .replaceAll(/(?<!\d)\d{1,3}(?:\\?\.\d{1,3}){3}(?!\d)/gu, (address) =>
        keptAddress.test(address.replaceAll('\\', '')) ? address : '<address>',
      )
      .replaceAll(
        /(?<![0-9a-z:])(?=[0-9a-f:]*[0-9a-f])(?:[0-9a-f]{1,4})?(?::[0-9a-f]{0,4}){2,7}(?![0-9a-z:])/giu,
        (address) => (/^(?:::1?|2001:db8:.*)$/iu.test(address) ? address : '<address>'),
      )
  );
}

/**
 * A value with every text in it, at any depth, {@link withoutAddresses}: scrubbed before it is
 * written as JSON, whose escaping would otherwise hide an address from the scrub.
 */
export function scrubbedDeep(value: unknown): unknown {
  if (typeof value === 'string') return withoutAddresses(value);
  if (Array.isArray(value)) return value.map(scrubbedDeep);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, scrubbedDeep(entry)]),
    );
  }
  return value;
}

function lines(outcome: PuniOpsVerifyOutcome): string[] {
  const { node, preview, cases, inventory } = outcome;
  // Upkeep is a change the preview reports and verify does not count: see upkeepTasks.
  const nothing = preview.upkeep.length === 0 ? 'nothing' : 'nothing but upkeep';
  const out = [
    preview.failed === undefined
      ? preview.changed.length === 0
        ? `ok    preview: the play would change ${nothing}`
        : `FAIL  preview: the play would change ${String(preview.changed.length)} tasks: ${preview.changed.join('; ')}`
      : `FAIL  preview: ${preview.failed}`,
    ...preview.upkeep.map((task) => `note  preview: upkeep, not drift: ${task}`),
    ...cases.map((one) =>
      one.passed
        ? `ok    ${one.id} (${one.leaf})`
        : `FAIL  ${one.id} (${one.leaf}): ${one.claim} ${one.reason ?? ''}`,
    ),
    ...inventory.flatMap((one) =>
      one.passed
        ? [`ok    inventory ${one.list}`]
        : [
            `FAIL  inventory ${one.list}: ${one.reason ?? ''}`,
            ...one.found.map((found) => `        ${found}`),
          ],
    ),
    ...(outcome.failed === undefined ? [] : [`FAIL  the verify play: ${outcome.failed}`]),
    ...outcome.scenarios.map(
      (one) =>
        `note  scenario ${one.path} (${one.leaf}) is not a probe; ${one.manual === undefined ? 'puni dash ops vm test runs it on a test VM' : `a person runs it by hand on a test VM: ${one.manual}`}`,
    ),
    `the preview's whole output: ${preview.log}`,
    `the verify play's whole output: ${outcome.log}`,
  ];
  const failed = cases.filter((one) => !one.passed).length;
  const lists = inventory.filter((one) => !one.passed).length;
  out.push(
    outcome.justRight
      ? `${node} is configured just right: ${String(cases.length)} cases and ${String(inventory.length)} lists pass, and the preview changes ${nothing}`
      : `${node} is not configured just right: ${String(failed)} of ${String(cases.length)} cases and ${String(lists)} of ${String(inventory.length)} lists fail${preview.failed !== undefined || preview.changed.length > 0 ? ', and the preview fails' : ''}`,
  );
  return out;
}

export const opsVerifyCommandBinding: PuniOpsCommandBindings['dash ops node verify'] = {
  input: ({ node, inventory, vars }) => ({
    node,
    inventory,
    ...(vars === undefined ? {} : { vars }),
  }),
  print(outcome, io, request) {
    if (request.json) {
      io.stdout(`${JSON.stringify(scrubbedDeep(outcome), null, 2)}\n`);
    } else {
      io.stdout(
        lines(outcome)
          .map((line) => `${withoutAddresses(line)}\n`)
          .join(''),
      );
    }
    return outcome.justRight ? puniExitCodes.done.code : puniExitCodes.failed.code;
  },
};

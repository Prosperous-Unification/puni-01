import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, choice, constant, message, multiple, object, option } from '@optique/core';
import type { PuniOpsCommandBindings, PuniOpsTestOutcome } from './contract';
import { nodeTypes } from './nodes';
import { scrubbedDeep, withoutAddresses } from './verify.command';

export const opsTestParser = object({
  kind: constant('dash ops vm test'),
  types: multiple(
    argument(choice(nodeTypes, { metavar: 'TYPE' }), {
      description: message`A node type to test on a fresh test VM; repeat for more.`,
    }),
    { min: 1 },
  ),
  quick: option('--quick', {
    description: message`Break only the cases of the roles changed since the type's last passing full test, and run no scenario; its stamp never lets a real node through.`,
  }),
  keep: option('--keep', {
    description: message`Keep each test VM after its test; a VM whose test failed is kept anyway.`,
  }),
  json: option('--json', { description: message`Print each type's steps as JSON.` }),
});

function lines(outcome: PuniOpsTestOutcome): string[] {
  return outcome.runs.flatMap((run) => [
    `${run.type} on ${run.vm}, commit ${run.commit.slice(0, 12)}, infra/ansible tree ${run.tree.slice(0, 12)}${run.quick === undefined ? '' : `, quick against ${run.quick.base.slice(0, 12)} (${run.quick.selected})`}:`,
    ...run.steps.map(
      (step) =>
        `  ${step.verdict === 'passed' ? 'ok     ' : step.verdict === 'failed' ? 'FAIL   ' : 'not run'} ${step.step}${step.detail === undefined ? '' : `: ${step.detail}`}`,
    ),
    `${run.type}: ${run.passed ? 'passed' : 'FAILED'}${run.scope === 'quick' ? ' (quick: no real apply rests on it)' : ''}; stamp ${run.stamp}; progress ${run.progress}${run.kept ? `; ${run.vm} is kept (puni dash ops vm down ${run.vm})` : ''}`,
  ]);
}

export const opsTestCommandBinding: PuniOpsCommandBindings['dash ops vm test'] = {
  input: ({ types, keep, quick }) => ({ types, keep, quick }),
  print(outcome, io, request) {
    io.stdout(
      request.json
        ? `${JSON.stringify(scrubbedDeep(outcome), null, 2)}\n`
        : lines(outcome)
            .map((line) => `${withoutAddresses(line)}\n`)
            .join(''),
    );
    return outcome.runs.every((run) => run.passed)
      ? puniExitCodes.done.code
      : puniExitCodes.failed.code;
  },
};

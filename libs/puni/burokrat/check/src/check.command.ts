import { puniExitCodes } from '@puni-monorepo/shared-command';
import { choice, constant, message, object, option, optional, string } from '@optique/core';
import { repositoryTypes, rulesUpgradeCommand } from '@puni-monorepo/shared-checkout';
import type { PuniCheckCommandBindings, PuniNewerRules } from './contract';
import { formatFinding } from './finding';
import { formatBrokenPrinciples } from './principles';

export const checkParser = object({
  kind: constant('burokrat check'),
  repo: optional(
    option('--repo', choice(repositoryTypes, { metavar: 'TYPE' }), {
      description: message`Judge the repository of this type (default: the one holding puni.json).`,
    }),
  ),
  project: optional(
    option('--project', string({ metavar: 'NAME' }), {
      description: message`Judge only what this project owns (system-state only).`,
    }),
  ),
  crossProjectLinks: option('--cross-project-links', {
    description: message`Judge only links and paths that leave their project (system-state only).`,
  }),
  staged: option('--staged', {
    description: message`Judge only the staged files, as the index holds them, for secrets and, in the records, review format.`,
  }),
  commits: optional(
    option('--commits', string({ metavar: 'BASE..HEAD' }), {
      description: message`Judge each commit of the range for secrets and, in the records repository, review format and the lifecycle of filed records. In the state repository check changes against the documentation they leave behind.`,
    }),
  ),
  merged: option('--merged', {
    description: message`The --commits range is merged history, never rewritten: remedies say so.`,
  }),
});

function formatNewer({ pin, ids }: PuniNewerRules): string {
  return `newer: puni.json pins rules version ${String(pin)}; later rules versions add or change: ${ids.join(', ')}; run ${rulesUpgradeCommand}\n`;
}

export const checkCommandBinding: PuniCheckCommandBindings['burokrat check'] = {
  input: ({ repo, project, crossProjectLinks, staged, commits, merged }) => ({
    repo,
    project,
    crossProjectLinks,
    staged,
    commits,
    merged,
  }),
  print(verdict, io) {
    const lines = verdict.findings.map(formatFinding);
    const newer = verdict.newer === undefined ? '' : formatNewer(verdict.newer);
    if (lines.length === 0) {
      io.stdout(`ok: ${verdict.summary}, no findings.\n${newer}`);
      return puniExitCodes.done.code;
    }
    const noun = lines.length === 1 ? 'finding' : 'findings';
    const broken = formatBrokenPrinciples(verdict.findings.map(({ rule }) => rule));
    io.stdout(
      `${lines.join('\n')}\nfail: ${verdict.summary}, ${String(lines.length)} ${noun}.\n${broken}${newer}`,
    );
    return puniExitCodes.failed.code;
  },
};

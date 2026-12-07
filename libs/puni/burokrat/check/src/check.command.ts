import { choice, constant, message, object, option, optional, string } from '@optique/core';
import { repositoryTypes, rulesUpgradeCommand } from '@puni-monorepo/shared-checkout';
import type { PuniCheckCommandBindings, PuniNewerRules } from './contract';
import { formatFinding } from './finding';

/**
 * `check [--repo TYPE] [--project NAME | --cross-project-links | --staged | --commits
 * BASE..HEAD [--merged]]`: judges one repository of the project against the rule set of its type, or one
 * part of it.
 */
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
    description: message`Judge only the staged files, as the index holds them, for secrets.`,
  }),
  commits: optional(
    option('--commits', string({ metavar: 'BASE..HEAD' }), {
      description: message`Judge what each commit of the range adds, and its message, for secrets.`,
    }),
  ),
  merged: option('--merged', {
    description: message`The --commits range is merged history, never rewritten: remedies say so.`,
  }),
});

/**
 * The line naming the rules that epochs after the repository's pin add or change, an older
 * variant of an id perhaps applying meanwhile, and how to take them.
 */
function formatNewer({ pin, ids }: PuniNewerRules): string {
  return `newer: puni.json pins rules epoch ${String(pin)}; later epochs add or change: ${ids.join(', ')}; run ${rulesUpgradeCommand}\n`;
}

/**
 * The `check` command: the service judges the repository. This prints each finding as
 * `<rule-id> <path>: <message>; fix: <remedy>`, a finding of `--commits` as
 * `<rule-id> <commit>:<path>: …`, then a summary naming the type and scope, and returns 1; with
 * no finding it prints one `ok` line and returns 0. When the run holds rules later than the
 * repository's pin, one `newer: ` line after the summary names them and
 * `puni burokrat repo upgrade`.
 */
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
      return 0;
    }
    const noun = lines.length === 1 ? 'finding' : 'findings';
    io.stdout(
      `${lines.join('\n')}\nfail: ${verdict.summary}, ${String(lines.length)} ${noun}.\n${newer}`,
    );
    return 1;
  },
};

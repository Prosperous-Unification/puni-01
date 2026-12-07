import { constant, message, object, option, optional, string } from '@optique/core';
import type { PuniCreatedRepository, PuniRepoCommandBindings } from './contract';

/** `init --name NAME [--owner OWNER]`: the governed pair to create here and beside here. */
export const repoInitParser = object({
  kind: constant('burokrat repo init'),
  name: option('--name', string({ metavar: 'NAME' }), {
    description: message`The system's name: its GitHub repository, beside it NAME-records.`,
  }),
  owner: optional(
    option('--owner', string({ metavar: 'OWNER' }), {
      description: message`The GitHub owner of both (default: the owner of puni's own repository).`,
    }),
  ),
});

/** The commands that make `repository` a pushed GitHub repository, one per line. */
function listNextSteps(repository: PuniCreatedRepository): string[] {
  const git = `git -C ${repository.root}`;
  return [
    ...(repository.hasGit ? [] : [`  ${git} init`]),
    `  ${git} add -A && ${git} commit -m 'Start'`,
    `  ${git} remote add origin ${repository.url}.git && ${git} push -u origin HEAD`,
  ];
}

/**
 * The `repo init` command: the service creates the system-state repository in the current
 * directory and its records repository beside it, running no git and reaching no network; this
 * prints each created directory and the next steps (`git init` where needed, creating the two
 * GitHub repositories, pushing), and returns 0.
 */
export const repoInitCommandBinding: PuniRepoCommandBindings['burokrat repo init'] = {
  input: ({ name, owner }) => ({ name, owner }),
  print({ state, records }, io) {
    io.stdout(
      [
        `created system-state ${state.root}`,
        `created system-records ${records.root}`,
        `next: create ${state.url} and ${records.url} (private) on GitHub, then:`,
        ...listNextSteps(state),
        ...listNextSteps(records),
        '',
      ].join('\n'),
    );
    return 0;
  },
};

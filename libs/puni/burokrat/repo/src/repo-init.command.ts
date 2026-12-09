import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, message, object, option, optional, string } from '@optique/core';
import type { PuniCreatedRepository, PuniRepoCommandBindings } from './contract';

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

function listNextSteps(repository: PuniCreatedRepository): string[] {
  const git = `git -C ${repository.root}`;
  return [
    ...(repository.hasGit ? [] : [`  ${git} init`]),
    `  ${git} add -A && ${git} commit -m 'Start'`,
    `  ${git} remote add origin ${repository.url}.git && ${git} push -u origin HEAD`,
  ];
}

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
    return puniExitCodes.done.code;
  },
};

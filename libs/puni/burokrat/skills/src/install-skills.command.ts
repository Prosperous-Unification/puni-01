import { puniExitCodes } from '@puni-monorepo/shared-command';
import { choice, constant, message, object, option, optional } from '@optique/core';
import { type PuniSkillsCommandBindings, skillsPlatforms } from './contract';

export const skillsInstallParser = object({
  kind: constant('burokrat skills install'),
  platform: optional(
    option('--platform', choice(skillsPlatforms, { metavar: 'PLATFORM' }), {
      description: message`Install for one harness: codex, claude, gemini, copilot or cursor.`,
    }),
  ),
});

export const skillsInstallCommandBinding: PuniSkillsCommandBindings['burokrat skills install'] = {
  input: ({ platform }) => ({ platform }),
  print({ created, legacy }, io) {
    const installed =
      created.length === 0
        ? ['PUNI skills are current.']
        : created.map((path) => `installed: ${path}`);
    io.stdout(
      `${[...installed, ...legacy.map((path) => `retired skill kept: ${path}`)].join('\n')}\n`,
    );
    return puniExitCodes.done.code;
  },
};

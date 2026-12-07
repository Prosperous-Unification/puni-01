import { choice, constant, message, object, option, optional } from '@optique/core';
import { type PuniSkillsCommandBindings, skillsPlatforms } from './contract';

/** Parses an installation for all harnesses or one selected with `--platform`. */
export const skillsInstallParser = object({
  kind: constant('burokrat skills install'),
  platform: optional(
    option('--platform', choice(skillsPlatforms, { metavar: 'PLATFORM' }), {
      description: message`Install for one harness: codex, claude, gemini, copilot or cursor.`,
    }),
  ),
});

/** Reports new paths or that the skills are current; a refused installation fails as a defect. */
export const skillsInstallCommandBinding: PuniSkillsCommandBindings['burokrat skills install'] = {
  input: ({ platform }) => ({ platform }),
  print({ created }, io) {
    io.stdout(
      created.length === 0
        ? 'PUNI skills are current.\n'
        : `${created.map((path) => `installed: ${path}`).join('\n')}\n`,
    );
    return 0;
  },
};

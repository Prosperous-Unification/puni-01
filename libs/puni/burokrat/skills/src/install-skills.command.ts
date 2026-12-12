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
  print({ created, updated, legacy }, io) {
    const installed = [
      ...created.map((path) => `installed: ${path}`),
      ...updated.map((path) => `updated: ${path}`),
    ];
    if (installed.length === 0) installed.push('PUNI skills are current.');
    io.stdout(
      `${[...installed, ...legacy.map((path) => `retired skill kept: ${path}`)].join('\n')}\n`,
    );
    return puniExitCodes.done.code;
  },
};

export const skillsRouteParser = object({ kind: constant('burokrat skills route') });

export const skillsRouteCommandBinding: PuniSkillsCommandBindings['burokrat skills route'] = {
  input: () => ({}),
  print({ directive }, io) {
    if (directive !== undefined) io.stdout(`${directive}\n`);
    return puniExitCodes.done.code;
  },
};

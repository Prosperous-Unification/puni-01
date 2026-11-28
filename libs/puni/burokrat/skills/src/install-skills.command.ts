import { choice, constant, message, object, option, optional } from '@optique/core';
import type { Command } from '@puni-monorepo/shared-command';
import type { Env, Service } from '@puni-monorepo/shared-service';
import {
  type SkillsInstallInput,
  type SkillsInstallOutcome,
  type SkillsInstallRequest,
  skillsPlatforms,
} from './contract';

/** Parses an installation for all harnesses or one selected with `--platform`. */
export const skillsInstallParser = object({
  kind: constant('skills install'),
  platform: optional(
    option('--platform', choice(skillsPlatforms, { metavar: 'PLATFORM' }), {
      description: message`Install for one harness: codex, claude, gemini, copilot or cursor.`,
    }),
  ),
});

/** Reports new paths or that the skills are current, and returns 1 for a refused installation. */
export function createSkillsInstallCommand({
  burokratSkillsInstallService,
  serviceEnv,
}: {
  readonly burokratSkillsInstallService: Service<SkillsInstallInput, SkillsInstallOutcome>;
  readonly serviceEnv: Env;
}): Command<SkillsInstallRequest> {
  return {
    async run(request, io) {
      const { output: outcome } = await burokratSkillsInstallService.run({
        input: { platform: request.platform },
        env: serviceEnv,
      });
      if (outcome.kind === 'refused') {
        io.stderr(`error: ${outcome.reason}\n`);
        return 1;
      }
      io.stdout(
        outcome.created.length === 0
          ? 'PUNI skills are current.\n'
          : `${outcome.created.map((path) => `installed: ${path}`).join('\n')}\n`,
      );
      return 0;
    },
  };
}

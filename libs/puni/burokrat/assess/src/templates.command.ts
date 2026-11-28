import { constant, message, object, option } from '@optique/core';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import type { Command } from '@puni-monorepo/shared-command';
import { ReviewTemplateFailed } from '@puni-monorepo/shared-records';
import type { AssessCallRequirements, AssessExports, TemplatesRequest } from './contract';

/** `templates [--json]`: available assessment criteria maps and their versions. */
export const templatesParser = object({
  kind: constant('assess templates'),
  json: option('--json', { description: message`Print template references as JSON.` }),
});

/** Lists the available templates, or reports an unreadable repository or catalog and exits 1. */
export function createTemplatesCommand({
  burokratAssessTemplatesService,
  serviceEnv,
}: AssessCallRequirements &
  Pick<AssessExports, 'burokratAssessTemplatesService'>): Command<TemplatesRequest> {
  return {
    async run(request, io) {
      try {
        const { output: templates } = await burokratAssessTemplatesService.run({
          input: {},
          env: serviceEnv,
        });
        io.stdout(
          request.json
            ? `${JSON.stringify(templates)}\n`
            : templates.map(({ id, version }) => `${id}@${version}\n`).join(''),
        );
        return 0;
      } catch (cause) {
        const reason = cause instanceof ReviewTemplateFailed ? cause.message : explainDefect(cause);
        if (reason === undefined) throw cause;
        io.stderr(`error: ${reason}\n`);
        return 1;
      }
    },
  };
}

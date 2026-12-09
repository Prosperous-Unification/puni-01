import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, message, object, option } from '@optique/core';
import type { PuniAssessCommandBindings } from './contract';

export const assessTemplatesParser = object({
  kind: constant('burokrat assess templates'),
  json: option('--json', { description: message`Print template references as JSON.` }),
});

export const assessTemplatesCommandBinding: PuniAssessCommandBindings['burokrat assess templates'] =
  {
    input: () => ({}),
    print(templates, io, request) {
      io.stdout(
        request.json
          ? `${JSON.stringify(templates)}\n`
          : templates.map(({ id, version }) => `${id}@${version}\n`).join(''),
      );
      return puniExitCodes.done.code;
    },
  };

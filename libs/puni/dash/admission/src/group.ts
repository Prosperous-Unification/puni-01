import { constant } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['admission'] };

/**
 * The `admission` group, parsed after its name. It has no commands yet, so it accepts only the bare
 * `admission`, a request to print the group's help.
 */
export const admissionParser = constant(helpRequest);

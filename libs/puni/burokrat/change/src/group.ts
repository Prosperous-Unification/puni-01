import { constant } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['change'] };

/** The `change` group after its name; no commands yet, so only a bare `change`, printing help. */
export const changeParser = constant(helpRequest);

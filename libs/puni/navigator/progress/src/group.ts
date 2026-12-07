import { constant } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['progress'] };

export const navigatorProgressParser = constant(helpRequest);

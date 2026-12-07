import { checkCommand } from './check.command';
import type { PuniCheckCommands } from './contract';

/** The commands of the check group, by command path. */
export const checkCommands: PuniCheckCommands = {
  'burokrat check': checkCommand,
};

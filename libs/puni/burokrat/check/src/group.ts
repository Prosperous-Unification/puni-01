import { checkCommand } from './check.command';
import type { CheckCommands } from './contract';

/** The commands of the check group, by command path. */
export const checkCommands: CheckCommands = {
  'burokrat check': checkCommand,
};

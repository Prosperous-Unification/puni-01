import { checkCommandBinding } from './check.command';
import type { PuniCheckCommandBindings } from './contract';

/** The commands of the check group, by command path. */
export const checkCommandBindings: PuniCheckCommandBindings = {
  'burokrat check': checkCommandBinding,
};

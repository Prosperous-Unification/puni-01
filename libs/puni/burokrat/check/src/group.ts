import { checkCommandBinding } from './check.command';
import type { PuniCheckCommandBindings } from './contract';

export const checkCommandBindings: PuniCheckCommandBindings = {
  'burokrat check': checkCommandBinding,
};

import { checkCommandBinding } from './check.command';
import type { PuniCheckCommandBindings } from './contract';
import { principlesCommandBinding } from './principles.command';
import { prioritiesCommandBinding } from './priorities.command';

export const checkCommandBindings: PuniCheckCommandBindings = {
  'burokrat check': checkCommandBinding,
  'burokrat principles': principlesCommandBinding,
  'burokrat priorities': prioritiesCommandBinding,
};

import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniPlanCommandBindings } from './contract';
import { planAdd } from './plan-add';

export const planAddParser = recordAddParser(planAdd);

export const planAddCommandBinding: PuniPlanCommandBindings['navigator plan add'] =
  recordAddCommandBinding;

import { recordAddCommandBinding, createRecordAddParser } from '@puni-monorepo/shared-records';
import type { PuniPlanCommandBindings } from './contract';
import { planAdd } from './plan-add';

export const planAddParser = createRecordAddParser(planAdd);

export const planAddCommandBinding: PuniPlanCommandBindings['navigator plan add'] =
  recordAddCommandBinding;

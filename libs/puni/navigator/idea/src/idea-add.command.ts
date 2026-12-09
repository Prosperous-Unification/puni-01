import { recordAddCommandBinding, createRecordAddParser } from '@puni-monorepo/shared-records';
import type { PuniIdeaCommandBindings } from './contract';
import { ideaAdd } from './idea-add';

export const ideaAddParser = createRecordAddParser(ideaAdd);

export const ideaAddCommandBinding: PuniIdeaCommandBindings['navigator idea add'] =
  recordAddCommandBinding;

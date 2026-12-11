import {
  formatIdeaData,
  isCalendarDate,
  PuniRecordKindUnpinned,
  requireKindAt,
} from '@puni-monorepo/shared-records';
import { refuseCall, type PuniServiceTable, serviceOf } from '@puni-monorepo/shared-service';
import type { PuniIdeaCommandSignatures, PuniIdeaRequirements } from './contract';
import { ideaAdd } from './idea-add';
import { listDueIdeas } from './idea-due';

export function createIdeaServices({
  recordFiling,
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
  ideaToday,
}: PuniIdeaRequirements): PuniServiceTable<PuniIdeaCommandSignatures> {
  const filing = recordFiling.service(ideaAdd);
  return {
    'navigator idea add': {
      name: 'navigator idea add',
      run: ({ input, env }) =>
        filing.run({
          input: { ...input, appendix: formatIdeaData(input.asked, input.due, input.conditions) },
          env,
        }),
    },
    'navigator idea due': serviceOf('navigator idea due', (root, { on }) => {
      const day = on ?? ideaToday();
      if (!isCalendarDate(day)) return refuseCall(`--on ${day} is not a YYYY-MM-DD calendar date`);
      const found = checkoutRegistry.locate(root);
      try {
        requireKindAt('idea', found.registry.rulesVersion);
      } catch (caught) {
        if (caught instanceof PuniRecordKindUnpinned) return refuseCall(caught.message);
        throw caught;
      }
      const records = checkoutRegistry.resolve(found, 'system-records');
      return listDueIdeas(recordsCatalog, checkoutFiles.open(records.root, records.type), day);
    }),
  };
}

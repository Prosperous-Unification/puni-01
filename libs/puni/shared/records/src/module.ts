import { DiBag } from 'di-bag';
import { createRecordFiling } from './record-filing.feature';
import { createReviewTemplates } from './review-templates.resource';
import { createRecordsCatalog } from './records.resource';

export const recordsModule = DiBag.createBuilder()
  .withServices({ recordsCatalog: createRecordsCatalog, reviewTemplates: createReviewTemplates })
  .withServices({ recordFiling: createRecordFiling })
  .buildModule({
    exportedServiceKeys: ['recordsCatalog', 'recordFiling', 'reviewTemplates'],
    moduleLabel: 'puni-shared-records',
  });

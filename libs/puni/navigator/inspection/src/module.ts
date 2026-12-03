import { DiBag } from 'di-bag';
import { createAnswersFiles } from './answers-file.resource';
import {
  createInspectionRunServices,
  createInspectionServices,
} from './inspection-services.feature';

/** The services of `puni navigator inspection advance` and `answer`, and what starts one; the host supplies the file system, and the checkout module `checkoutRegistry`. */
export const navigatorInspectionModule = DiBag.createBuilder()
  .withServices({ answersFiles: createAnswersFiles })
  .withServices({
    navigatorInspectionServices: createInspectionServices,
    navigatorInspectionRunServices: createInspectionRunServices,
  })
  .buildModule({
    exportedServiceKeys: ['navigatorInspectionServices', 'navigatorInspectionRunServices'],
    moduleLabel: 'puni-navigator-inspection',
  });

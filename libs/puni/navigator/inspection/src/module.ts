import { DiBag } from 'di-bag';
import { createAnswersFiles } from './answers-file.resource';
import { createInspectionServices } from './inspection-services.feature';

/** The services of `puni navigator inspection advance` and `answer`; the host supplies the file system. */
export const navigatorInspectionModule = DiBag.createBuilder()
  .withServices({ answersFiles: createAnswersFiles })
  .withServices({ navigatorInspectionServices: createInspectionServices })
  .buildModule({
    exportedServiceKeys: ['navigatorInspectionServices'],
    moduleLabel: 'puni-navigator-inspection',
  });

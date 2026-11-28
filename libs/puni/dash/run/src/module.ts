import { DiBag } from 'di-bag';
import { createRunLogCommand } from './run-log.command';
import { createRunLogService } from './run-log.feature';

/** `puni dash run log`; the records module supplies the record filing, the host the call's env. */
export const dashRunModule = DiBag.createBuilder()
  .withServices({ dashRunLogService: createRunLogService })
  .withServices({ dashRunLogCommand: createRunLogCommand })
  .buildModule({
    exportedServiceKeys: ['dashRunLogCommand', 'dashRunLogService'],
    moduleLabel: 'puni-dash-run',
  });

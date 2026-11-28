import type { Command } from '@puni-monorepo/shared-command';
import {
  createRecordAddCommand,
  type RecordAddService,
  recordAddParser,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';
import { adrAdd } from './adr-add';
import type { AdrAddRequest } from './contract';

/** One decision to file, with the options of `recordAddParser`. */
export const adrAddParser = recordAddParser(adrAdd);

/**
 * The `adr add` command: files the record in `bur/adr/` of the records repository as
 * `createRecordAddCommand` of `@puni-monorepo/shared-records` says, every outcome and exit code included.
 */
export function createAdrAddCommand({
  burokratAdrAddService,
  serviceEnv,
}: {
  readonly burokratAdrAddService: RecordAddService;
  readonly serviceEnv: Env;
}): Command<AdrAddRequest> {
  return createRecordAddCommand(burokratAdrAddService, serviceEnv);
}

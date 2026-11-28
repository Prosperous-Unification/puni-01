import type { Command } from '@puni-monorepo/shared-command';
import {
  createRecordAddCommand,
  type RecordAddService,
  recordAddParser,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';
import { researchAdd } from './research-add';
import type { ResearchAddRequest } from './contract';

/** One research to file, with the options of `recordAddParser`. */
export const researchAddParser = recordAddParser(researchAdd);

/**
 * The `research add` command: files the record in `nav/research/` of the records repository as
 * `createRecordAddCommand` of `@puni-monorepo/shared-records` says, every outcome and exit code included.
 */
export function createResearchAddCommand({
  navigatorResearchAddService,
  serviceEnv,
}: {
  readonly navigatorResearchAddService: RecordAddService;
  readonly serviceEnv: Env;
}): Command<ResearchAddRequest> {
  return createRecordAddCommand(navigatorResearchAddService, serviceEnv);
}

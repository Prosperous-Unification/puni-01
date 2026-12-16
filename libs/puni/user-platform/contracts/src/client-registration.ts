import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { problemOf } from './problem-text';

const dcrSettingRequest = type({ '+': 'delete', dcr: "'allowed' | 'refused'" });

/** Whether the organization's members may consent to clients that registered themselves. */
export interface PuniDcrSettingBody {
  readonly dcr: 'allowed' | 'refused';
}

export function readDcrSettingRequest(received: unknown): PuniValueOrProblem<PuniDcrSettingBody> {
  const request = dcrSettingRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

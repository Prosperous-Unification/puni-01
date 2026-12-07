import {
  type PuniDefectRemedy,
  findDefect,
  type PuniRuleFinding,
} from '@puni-monorepo/shared-failures';
import { checkoutDefects, PuniFileUnreadable } from './failures';

export function findCheckoutDefect(
  caught: unknown,
  remedies: readonly PuniDefectRemedy[] = [],
): PuniRuleFinding | undefined {
  return findDefect(caught, [...checkoutDefects, ...remedies]);
}

/** `undefined` for anything that is no defect, for the caller to rethrow. */
export function explainDefect(
  caught: unknown,
  remedies: readonly PuniDefectRemedy[] = [],
): string | undefined {
  if (caught instanceof PuniFileUnreadable) return caught.message;
  const defect = findCheckoutDefect(caught, remedies);
  return defect === undefined ? undefined : `${defect.message}; fix: ${defect.remedy}`;
}

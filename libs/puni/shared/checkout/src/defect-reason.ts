import {
  type PuniDefectRemedy,
  findDefect,
  type PuniRuleFinding,
} from '@puni-monorepo/shared-failures';
import { checkoutDefects, PuniFileUnreadable } from './failures';

/** The finding `caught` stands for when it is a defect of the checkout or of `remedies`. */
export function findCheckoutDefect(
  caught: unknown,
  remedies: readonly PuniDefectRemedy[] = [],
): PuniRuleFinding | undefined {
  return findDefect(caught, [...checkoutDefects, ...remedies]);
}

/**
 * The one-line reason a feature reports a defective repository with, when `caught` stands for
 * one: a file that cannot be read gives its message, a defect of the checkout or of `remedies`
 * `<message>; fix: <remedy>`. Anything else is `undefined`, for the caller to rethrow.
 */
export function explainDefect(
  caught: unknown,
  remedies: readonly PuniDefectRemedy[] = [],
): string | undefined {
  if (caught instanceof PuniFileUnreadable) return caught.message;
  const defect = findCheckoutDefect(caught, remedies);
  return defect === undefined ? undefined : `${defect.message}; fix: ${defect.remedy}`;
}

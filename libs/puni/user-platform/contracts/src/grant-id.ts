import { type } from 'arktype';
import type { PuniGrantId } from '@puni-monorepo/user-platform-domain';

export const grantId = type('string').narrow(
  (id, context): id is PuniGrantId => id.startsWith('grant_') || context.mustBe('a grant id'),
);

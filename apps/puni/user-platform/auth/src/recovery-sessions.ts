import type { PuniRecoveryAdmission } from '@puni-monorepo/user-platform-identity';
import { authPath } from './better-auth';
import {
  enforcementRoute,
  recoveryConfirmationRoute,
  recoveryRoute,
} from './transport/enforcement-routes';
import { rolloutSettingRoutes } from './transport/rollout-routes';
import { ssoConnectionRoutes } from './transport/sso-routes';

const ssoSettingRoutes: ReadonlySet<string> = new Set([
  ...ssoConnectionRoutes,
  ...rolloutSettingRoutes,
  enforcementRoute,
]);

/** better-auth's routes that end the session or begin another recovery's sign-in. */
const endingAuthPaths: ReadonlySet<string> = new Set([
  '/sign-out',
  '/passkey/generate-authenticate-options',
]);

/** What a request at `route`, auth's own or `path` of better-auth's, asks of its session. */
export function recoveryAdmissionOf({
  route,
  path,
  organization,
}: {
  readonly route: string;
  readonly path: string;
  readonly organization: string | undefined;
}): PuniRecoveryAdmission {
  if (route === `${authPath}/*`) {
    const isEnding = endingAuthPaths.has(path.slice(authPath.length));
    return { asks: isEnding ? 'ending' : 'anything' };
  }
  if (route === recoveryRoute) return { asks: 'ending' };
  if (route === recoveryConfirmationRoute) return { asks: 'confirmation' };
  return ssoSettingRoutes.has(route) && organization !== undefined
    ? { asks: 'sso-settings', organization }
    : { asks: 'anything' };
}

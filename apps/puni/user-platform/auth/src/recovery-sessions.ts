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

/** better-auth's route that reads the session itself, which a recovery's pages ask first. */
const ownSessionAuthPath = '/get-session';

/** What a `method` request at `route`, auth's own or `path` of better-auth's, asks of its session. */
export function recoveryAdmissionOf({
  method,
  route,
  path,
  organization,
}: {
  readonly method: string;
  readonly route: string;
  readonly path: string;
  readonly organization: string | undefined;
}): PuniRecoveryAdmission {
  if (route === `${authPath}/*`) {
    const authRoute = path.slice(authPath.length);
    if (method === 'GET' && authRoute === ownSessionAuthPath) return { asks: 'own-session' };
    return { asks: endingAuthPaths.has(authRoute) ? 'ending' : 'anything' };
  }
  if (route === recoveryRoute) return { asks: 'ending' };
  if (route === recoveryConfirmationRoute) return { asks: 'confirmation' };
  return ssoSettingRoutes.has(route) && organization !== undefined
    ? { asks: 'sso-settings', organization }
    : { asks: 'anything' };
}

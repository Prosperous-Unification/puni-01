import {
  activityShownTo,
  type PuniActivityReadingPorts,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import {
  createActivityLogRoutes,
  type PuniActivityLogRequests,
} from './transport/activity-log-routes';

function activityLogRequestsOf(
  auth: PuniAuth,
  ports: PuniActivityReadingPorts,
): PuniActivityLogRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    async activityShownTo({ person }, { organization, query }) {
      const answer = await activityShownTo(ports, { organization, person, query });
      if ('refusal' in answer) return answer;
      const activity = answer.activity.map(({ actor, session, action, target, summary, at }) => ({
        actor,
        session,
        action,
        target,
        summary,
        at: at.toISOString(),
      }));
      return { activity };
    },
  };
}

export function activityLogRoutesOf(auth: PuniAuth, ports: PuniActivityReadingPorts) {
  return createActivityLogRoutes(activityLogRequestsOf(auth, ports));
}

import { reachOf, type PuniDecisionReach } from '@puni-monorepo/shared-plan';
import { refuseCall, type PuniService, serviceOf } from '@puni-monorepo/shared-service';
import type { PuniFiledPlansResource, PuniPlanImpactInput } from './contract';

export function createPlanImpactService(
  filedPlans: PuniFiledPlansResource,
): PuniService<PuniPlanImpactInput, PuniDecisionReach> {
  return serviceOf('navigator plan impact', (root, { path, point, option }) => {
    const { plan, points } = filedPlans.readForm2(root, path);
    const held = points.find(({ id }) => id === point);
    if (held === undefined) return refuseCall(`${path} holds no point ${point}`);
    if (option !== undefined && !held.options.some(({ id }) => id === option)) {
      return refuseCall(`the point ${point} offers no option ${option}`);
    }
    return reachOf(plan, points, point, option);
  });
}

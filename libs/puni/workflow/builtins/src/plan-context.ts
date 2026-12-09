import { readDraftedSettings } from '@puni-monorepo/shared-drafting';
import { type PuniPlanningRunRepositories, planSettings } from '@puni-monorepo/shared-planning';
import { leakIn } from '@puni-monorepo/shared-points';
import {
  type PuniRecordRef,
  recordPlaceOf,
  runLinkOf,
  stressTemplateId,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { createTask } from '@puni-monorepo/shared-workflow';
import { filedIn } from './closing';
import { PuniPlanRefused, refuseInput, refusePlan } from './failures';
import { dueIdeasOf } from './plan-ideas';
import {
  type PuniPlanRunState,
  type PuniPlanRunUpdate,
  type PuniPlanSdk,
  unusedSettingProblem,
} from './plan-run';
import { hostRoots } from './reply-round';

/** The run's first step: its pin, settings, the plans it replaces and the ideas due. */
export function contextTask(puni: PuniPlanSdk) {
  return createTask<PuniPlanRunState, PuniPlanRunUpdate>('context', {
    run: async ({ puniInputs }, env) => {
      const { size } = puniInputs;
      if (size !== undefined && size !== 'small' && size !== 'normal' && size !== 'risky') {
        refuseInput(`the input size is ${size}, which is not small, normal or risky`);
      }
      const run = runLinkOf(env);
      const runId = run.id;
      const { output, meta } = await puni.navigator.planning.pin.plan({
        input: {
          settings: puniInputs['settings-preset'],
          set: puniInputs['settings-override'],
        },
        env,
      });
      const read = readDraftedSettings(planSettings, output.settings);
      if ('problem' in read) refusePlan(`the settings of the run: ${read.problem}`);
      const unused = unusedSettingProblem(read.settings.values);
      if (unused !== undefined) refusePlan(unused);
      const leak = leakIn({ goal: puniInputs['goal'] }, hostRoots(output.repositories, env));
      if (leak !== undefined) refusePlan(`the goal cannot be kept: ${leak.problem}`);
      const found = puni.checkoutRegistry.locate(env.workspace.root);
      const { root } = puni.checkoutRegistry.resolve(found, 'system-state');
      const { criteria } = puni.reviewTemplates.load(root, stressTemplateId);
      const supersedes = puniInputs['supersedes'] ?? '';
      const replaces = await replacedPlans(puni, supersedes, output.repositories, runId, env);
      const idea = puniInputs['idea']?.trim() ?? '';
      const carries =
        idea === '' ? undefined : await takenIdea(puni, idea, output.repositories, runId, env);
      return {
        replaces,
        ...(carries === undefined ? {} : { carries }),
        dueIdeas: await dueIdeasOf(puni, found, env),
        repositories: output.repositories,
        commit: output.commit,
        settings: output.settings,
        run,
        stressCriteria: criteria,
        ...(size === undefined ? {} : { chosenSize: size }),
        reachedAt: meta.finishedAt,
      };
    },
  });
}

/** `given` is a comma-separated list of plan paths or names; throws naming one that is no current plan. */
async function replacedPlans(
  puni: PuniPlanSdk,
  given: string,
  repositories: PuniPlanningRunRepositories,
  run: string,
  env: PuniServiceCallEnv,
): Promise<readonly PuniRecordRef[]> {
  const paths = given
    .split(',')
    .map((path) => path.trim())
    .filter((path) => path !== '');
  if (paths.length === 0) return [];
  const { output } = await puni.burokrat.record.current({
    input: { repository: filedIn(repositories), run, kind: 'plan' },
    env,
  });
  return paths.map((path) => {
    const found = output.find((plan) => plan.path === path || plan.ref.path === path);
    if (found === undefined)
      throw new PuniPlanRefused({ details: { reason: `${path} is not a current plan` } });
    return found.ref;
  });
}

/** The idea `path` names, taken up and not yet carried out; throws naming what it is instead. */
async function takenIdea(
  puni: PuniPlanSdk,
  path: string,
  repositories: PuniPlanningRunRepositories,
  run: string,
  env: PuniServiceCallEnv,
): Promise<PuniRecordRef> {
  const { output } = await puni.burokrat.record.current({
    input: { repository: filedIn(repositories), run, kind: 'idea' },
    env,
  });
  const found = output.find((idea) => idea.path === path || idea.ref.path === path);
  const done = found === undefined ? undefined : recordPlaceOf(found.path)?.status;
  if (found === undefined || done === '040-completed') {
    const reason = `${path} is no idea taken up; move it to 020-confirmed with puni burokrat record status ${path} 020-confirmed`;
    throw new PuniPlanRefused({ details: { reason } });
  }
  return found.ref;
}

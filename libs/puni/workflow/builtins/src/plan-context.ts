import { isRecord } from '@puni-monorepo/shared-checkout';
import { Annotation } from '@langchain/langgraph';
import {
  judgeBuildable,
  judgeForm2Acceptance,
  mergeAuthorityOf,
  sourceDeliveryForm,
} from '@puni-monorepo/shared-plan';
import { type } from 'arktype';
import { digestOfDraft, readDraftedSettings } from '@puni-monorepo/shared-drafting';
import { planSettings } from '@puni-monorepo/shared-planning';
import { percentOfShare, leakIn } from '@puni-monorepo/shared-points';
import * as records from '@puni-monorepo/shared-records';
import { PuniServiceCallRefused, type PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { createTask, createAgentTask, sha256 } from '@puni-monorepo/shared-workflow';
import { filedIn, lastValueChannel, requireKept, type PuniWorkflowSdkCall } from './closing';
import { PuniPlanRefused, refuseInput, refusePlan } from './failures';
import { dueIdeasOf } from './plan-ideas';
import * as planning from './plan-run';
import { ownerQuestions, policyOf, proofIdentity, scoreIdentitiesOf } from './plan-size';
import { hostRoots, refusedReply } from './reply-round';

/** Keeps the selected record and immutable payload digest across planning checkpoints. */
export const adoptionState = Annotation.Root({
  ...planning.PuniPlanRunStateAnnotation.spec,
  adoptedWorkDigest: lastValueChannel<string>(),
  adoption: lastValueChannel<{ ref: records.PuniRecordRef; path: string }>(),
});
type ExportPlan = PuniWorkflowSdkCall<
  { path: string; format: 'wbs-plan' },
  { settings: { name: string } }
>;
/** The shipped plan export service checks reciprocal links, accepted work and effective settings on retry. */
export type PuniAdoptionSdk = planning.PuniPlanSdk & {
  navigator: { plan: { export?: ExportPlan } };
};
/** Pins the planning run and resolves an explicit adoption to one confirmed record or its linked successor. */
export function contextTask(puni: PuniAdoptionSdk) {
  return createTask<planning.PuniPlanRunState, Partial<typeof adoptionState.State>>('context', {
    run: async ({ puniInputs }, env) => {
      const strictness = puniInputs['strictness'];
      let set = puniInputs['settings-override'];
      if (strictness !== undefined) {
        const overrides: unknown = JSON.parse(set ?? '{}');
        if (!isRecord(overrides)) refuseInput('settings-override must be an object');
        if ('strictness' in overrides && overrides['strictness'] !== strictness)
          refuseInput('choose one strictness for the input and settings-override');
        set = JSON.stringify({ ...overrides, strictness });
      }
      const { size } = puniInputs;
      if (size !== undefined && size !== 'small' && size !== 'normal' && size !== 'risky') {
        refuseInput(`the input size is ${size}, which is not small, normal or risky`);
      }
      const run = records.runLinkOf(env);
      const input = { settings: puniInputs['settings-preset'], set };
      const { output, meta } = await puni.navigator.planning.pin.plan({ input, env });
      const read = readDraftedSettings(planSettings, output.settings);
      if ('problem' in read) refusePlan(`the settings of the run: ${read.problem}`);
      const unused = planning.unusedSettingProblem(read.settings.values);
      if (unused !== undefined) refusePlan(unused);
      const leak = leakIn({ goal: puniInputs['goal'] }, hostRoots(output.repositories, env));
      if (leak !== undefined) refusePlan(`the goal cannot be kept: ${leak.problem}`);
      const found = puni.checkoutRegistry.locate(env.workspace.root);
      const { root } = puni.checkoutRegistry.resolve(found, 'system-state');
      const { criteria } = puni.reviewTemplates.load(root, records.stressTemplateId);
      const supersedes = puniInputs['supersedes'] ?? '';
      const current = async (kind: 'plan' | 'idea') =>
        (
          await puni.burokrat.record.current({
            input: { repository: filedIn(output.repositories), run: run.id, kind },
            env,
          })
        ).output;
      const paths = supersedes
        .split(',')
        .map((path) => path.trim())
        .filter(Boolean);
      const plans = paths.length ? await current('plan') : [];
      const adoption = await adoptionRecord(puni, puniInputs, output, plans, env);
      const replaces = adoption
        ? [adoption.ref]
        : paths.map((path) => {
            const found = plans.find((plan) => plan.path === path || plan.ref.path === path);
            return found?.ref ?? refusePlan(path + ' is not a current plan');
          });
      const idea = puniInputs['idea']?.trim() ?? '';
      const carries = idea === '' ? undefined : takenIdea(await current('idea'), idea);
      return {
        replaces,
        ...(adoption && {
          adoption,
          ...(adoption.path !== supersedes && {
            published: {
              path: adoption.path,
              outcome: 'filed' as const,
              conflicts: [],
              predecessors: [adoption.ref.path],
              commit: requireKept(output.settings.commit ?? undefined, 'records revision'),
              branch: output.repositories.records.branch,
              checkout: 'kept' as const,
              notes: [],
            },
          }),
        }),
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

type ListedRecords = Awaited<
  ReturnType<planning.PuniPlanSdk['burokrat']['record']['current']>
>['output'];

function takenIdea(output: ListedRecords, path: string): records.PuniRecordRef {
  const found = output.find((idea) => idea.path === path || idea.ref.path === path);
  const done = found === undefined ? undefined : records.recordPlaceOf(found.path)?.status;
  if (found === undefined || done === '040-completed') {
    const reason = `${path} is no idea taken up; move it to 020-confirmed with puni burokrat record status ${path} 020-confirmed`;
    throw new PuniPlanRefused({ details: { reason } });
  }
  return found.ref;
}

type PlanPin = Awaited<
  ReturnType<planning.PuniPlanSdk['navigator']['planning']['pin']['plan']>
>['output'];

async function adoptionRecord(
  puni: PuniAdoptionSdk,
  inputs: planning.PuniPlanRunState['puniInputs'],
  pin: PlanPin,
  output: ListedRecords,
  env: PuniServiceCallEnv,
) {
  const digest = inputs['adopt-digest'];
  if (digest === undefined) return undefined;
  const supersedes = inputs['supersedes'] ?? '';
  const place = records.recordPlaceOf(supersedes);
  if (
    place?.kind !== 'plan' ||
    place.status !== '020-confirmed' ||
    supersedes.includes(',') ||
    !/^[0-9a-f]{64}$/u.test(digest) ||
    inputs['idea'] !== undefined
  )
    refuseInput(
      'adoption needs one confirmed plan path in supersedes and its record digest in adopt-digest',
    );
  if (!pin.settings.commit || !pin.settings.strictnessSettings?.owner.sourceMergeGrant)
    refusePlan('adoption needs a committed source merge grant');
  const ref = { path: place.name, digest };
  const prior = output.find(({ path }) => path === supersedes);
  if (prior?.ref.digest === digest) return { ref, path: prior.path };
  if (!prior) {
    // A retry must describe the accepted delivery. The records commit itself advances at filing.
    const { deliveryTarget } = sourceDeliveryForm(pin.repositories.state);
    const { values, strictnessSettings } = pin.settings;
    const request = digestOfDraft({
      goal: inputs['goal'],
      size: inputs['size'],
      deliveryTarget,
      settings: { values, strictnessSettings },
    });
    const path = supersedes + '#' + digest + '@' + request;
    const exportPlan = requireKept(puni.navigator.plan.export, 'plan export service');
    const linkedTitle = async (path: string) =>
      (await exportPlan({ input: { path, format: 'wbs-plan' }, env })).output.settings.name;
    const title = await linkedTitle(path);
    const matches = output.filter((record) => 'title' in record && record.title === title);
    for (const successor of matches) {
      try {
        await linkedTitle(path + '@' + successor.path);
      } catch (cause) {
        if (cause instanceof PuniServiceCallRefused) continue;
        throw cause;
      }
      const observed = await puni.navigator.planning.pin.plan({
        input: { settings: inputs['settings-preset'] },
        env,
      });
      if (observed.output.settings.commit !== pin.settings.commit)
        refusePlan('the records revision changed while locating the successor');
      return { ref, path: successor.path };
    }
  }
  return refusePlan('the selected predecessor has moved, changed or been superseded');
}

/** The accepted work and choices that a successor must still hold after release and verification. */
export function acceptedWorkDigest(
  plan: records.PuniPlanForm2Draft,
  points: planning.PuniPlanRunState['points'],
) {
  return digestOfDraft([
    { ...plan, mayMerge: undefined },
    points.map((point) => ({ ...point, verification: undefined, status: undefined })),
  ]);
}

const snapshot = type({ '+': 'reject', body: 'string > 0' });

function adoptionFromBody(body: string, state: planning.PuniPlanRunState) {
  const ref = requireKept(state.replaces?.[0], 'record reference');
  if (sha256(body) !== ref.digest)
    return refusedReply('digest', 'the returned body differs from the selected record');
  const held = records.readRecordData('plan', body, records.recordDataSchemas);
  const read = held.kind === 'document' && records.judgePlanForm2(held.document);
  if (!read || 'problem' in read || read.document.outcome !== 'accepted')
    return refusePlan('adoption requires an accepted plan');
  const prior = read.document;
  if (prior.rounds.some(({ id }, index) => id !== 'S' + String(index + 1)))
    return refusePlan('the historical round identifiers cannot be preserved in the successor');
  const problem = judgeForm2Acceptance(prior) ?? judgeBuildable(prior)[0]?.reason;
  if (problem) return refusePlan(problem);
  if (prior.points.some(({ resolution }) => resolution?.by === 'owner' && !resolution.round))
    return refusePlan('the predecessor lacks the round behind a personal decision');
  const settings = requireKept(state.settings, 'settings');
  const repositories = requireKept(state.repositories, 'repositories');
  const form = sourceDeliveryForm(repositories.state);
  if (
    prior.plan.goal !== state.puniInputs['goal'] ||
    (state.chosenSize && state.chosenSize !== prior.size) ||
    (prior.schema === 'puni.plan/9' &&
      digestOfDraft(prior.deliveryTarget) !== digestOfDraft(form.deliveryTarget))
  )
    return refusePlan('adoption requires the same goal, size and delivery target');
  const authority = mergeAuthorityOf({
    ...form,
    plan: prior.plan,
    settings,
    size: prior.size,
    rounds: [],
  });
  if ('problem' in authority || !authority.mayMerge)
    return refusePlan('the accepted work is outside the current source grant');
  const historical = mergeAuthorityOf(prior);
  if ('problem' in historical) return refusePlan(historical.problem);
  const needsMergeDecision = !historical.mayMerge && historical.source !== 'owner fallback';
  const proposal = {
    ...prior.plan,
    mayMerge: !needsMergeDecision,
    record: { ...prior.plan.record, title: 'Adopt ' + prior.plan.record.title },
    workItems:
      prior.schema !== 'puni.plan/6'
        ? prior.plan.workItems
        : prior.plan.workItems.map((work) => ({
            ...work,
            estimates: work.estimates.map((estimate) =>
              estimate.confidence === undefined
                ? estimate
                : { ...estimate, confidence: percentOfShare(estimate.confidence) },
            ),
          })),
    dispositions: [
      ...prior.plan.dispositions,
      ...prior.plan.workItems.map(({ number }) => ({
        from: { ref, workItem: number },
        outcome: 'became' as const,
        items: [number],
        reason: 'Carry the accepted work into the successor.',
      })),
    ],
  };
  const points = records.inPercent(prior).points;
  const proofs = 'proofs' in prior ? prior.proofs : undefined;
  const update = {
    proposal,
    points,
    adoptedWorkDigest: acceptedWorkDigest(proposal, points),
    chosenSize: prior.size,
    rounds: prior.rounds,
    needsMergeDecision,
    proofs,
    proofAnchors: Object.fromEntries(
      Object.entries(proofs ?? {}).flatMap(([id, proof]) =>
        proof.anchor ? [[id, proof.anchor]] : [],
      ),
    ),
    facts: [],
    stressed: prior.rounds.some(({ node }) => node === 'stress'),
  };
  const adopted = { ...state, ...update };
  const original = { ...adopted, proposal: prior.plan };
  const released = { ...adopted, proposal: { ...proposal, mayMerge: true } };
  const carriedProofs = { ...proofs };
  for (const point of points) {
    const proof = proofs?.[point.id];
    if (
      proof?.anchor &&
      point.verification?.holds &&
      policyOf(adopted)?.verification.recheck === 'changed-evidence' &&
      proofIdentity(original, point) === proof.identity
    )
      carriedProofs[point.id] = { ...proof, identity: proofIdentity(released, point) };
  }
  return {
    kind: 'accepted' as const,
    update: {
      ...update,
      proofs: proofs && carriedProofs,
      scoreIdentities: scoreIdentitiesOf(adopted),
    },
  };
}

/** Authenticates the exact record body against the remote catalog before importing its accepted work and original decision rounds. */
export function adoptionTask() {
  type State = planning.PuniPlanRunState & Partial<Pick<typeof adoptionState.State, 'adoption'>>;
  return createAgentTask<State, Partial<typeof adoptionState.State>, typeof snapshot>(
    'read-adoption',
    {
      instructions:
        'Use read-only access to the named file at the records revision shown. Return its complete body after the closing front matter delimiter, byte for byte, including leading and trailing newlines. Use a file to serialize the reply. The catalog digest checks the bytes.',
      input: (state) => ({
        path: state.adoption?.path,
        records: state.repositories?.records.root,
        revision: state.settings?.commit,
      }),
      reply: {
        schema: snapshot,
        judge: ({ body }, state) => Promise.resolve(adoptionFromBody(body, state)),
      },
      then: 'check-adoption',
    },
  );
}

/** A release binds the current personal reply to the named predecessor and the work shown. */
export function releaseTaskFor(
  puni: planning.PuniPlanSdk,
  task: planning.PuniPlanRunTask,
): planning.PuniPlanRunTask {
  const [id, ask, options] = task;
  if (id !== 'ask') return task;
  const schema = type({
    '+': 'reject',
    digest: 'string > 0',
    merges: { '+': 'reject', by: "'puni' | 'person'", words: /\S/u },
  });
  const [, release] = createAgentTask<
    planning.PuniPlanRunState,
    planning.PuniPlanRunUpdate,
    typeof schema
  >('ask', {
    performer: 'person',
    instructions:
      'Review the named confirmed plan, target and work. Reply with its digest and your own words in merges. Choose puni to release this merge or person to keep the reservation.',
    input: (state) => ({
      predecessor: state.replaces?.[0],
      digest: state.puniInputs['adopt-digest'],
      mergeAuthority: ownerQuestions(state, []).mergeAuthority,
    }),
    reply: {
      schema,
      judge: planning.judgeAtRunPin(puni, 'ask', (reply, state, turn) => {
        if (
          turn.env.actor.kind !== 'person' ||
          turn.made.kind !== 'handedOut' ||
          reply.digest !== state.puniInputs['adopt-digest']
        )
          return refusedReply('release', 'a current personal reply must name the selected digest');
        return planning.acceptReply({
          needsMergeDecision: false,
          mergeDecision: { ...reply.merges, round: 'S' + String(state.rounds.length + 1) },
        });
      }),
    },
    then: 'check-adoption',
  });
  return [
    id,
    (state, config) =>
      state.puniInputs['adopt-digest'] && state.needsMergeDecision
        ? release(state, config)
        : ask(state, config),
    { ...options, ends: [...(options.ends ?? []), 'check-adoption'] },
  ];
}

const optionalInput = (description: string) => ({ description, optional: true });
/** The goal and settings for a new plan, a named revision or a digest-pinned adoption. */
export const planInputs = {
  strictness: optionalInput(
    'Planning scrutiny: light, standard or strict. Strict reserves substantive choices and final acceptance for the owner.',
  ),
  goal: { description: 'What the plan is for, with the artifacts it names.' },
  'adopt-digest': optionalInput(
    'Adopt the single confirmed plan in supersedes at this expected record-body digest.',
  ),
  supersedes: optionalInput('The comma-separated paths of the current plans this one replaces.'),
  idea: optionalInput(
    'The path of an idea in nav/ideas/020-confirmed/ this plan carries out; filing an accepted plan moves it to 040-completed.',
  ),
  size: optionalInput(
    'small, normal or risky: the size the owner sets. Left out, puni proposes one. A plan puni finds risky stays risky.',
  ),
  'settings-preset': optionalInput(
    'Choose a committed nav/settings/plan/<name>.json preset or quick. Omit the selector to use the committed default, falling back to shipped settings when it is absent.',
  ),
  'settings-override': optionalInput(
    'A JSON object of settings merged over the preset, such as {"stress":{"rounds":1}}; stress.enabled and stress.runs are refused.',
  ),
};

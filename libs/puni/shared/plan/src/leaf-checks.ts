import { areWeights, estimateDrift, itemDays, leavesOf } from '@puni-monorepo/shared-records';
import { isStepCode } from '@puni-monorepo/shared-workflow';
import { type PuniPlanDraftProblem, problemsOf, repeatedIn } from './draft-problem';
import type { PuniPlanDraftWork } from './tree-checks';

/** The most days the platform takes for any one point of an estimate. */
const mostDays = 44_739_242;

/** What is wrong with the leaves of a draft, none of which may be estimated at more than `maxDays`, and with its parents. */
export function judgeLeaves(
  { workItems, steps, estimating }: PuniPlanDraftWork,
  maxDays: number,
): readonly PuniPlanDraftProblem[] {
  const leaves = leavesOf(workItems);
  const codes = steps.map(({ code }) => code);
  const bare = leaves.filter(({ evidence }) => evidence.every((shown) => shown.trim() === ''));
  const lacking = leaves.flatMap(({ number, estimates }) => {
    const missing = codes.filter((code) => !estimates.some(({ step }) => step === code));
    return missing.length > 0 || estimates.length === 0 ? [{ number, missing }] : [];
  });
  const twice = leaves.flatMap(({ number, estimates }) =>
    repeatedIn(estimates.map(({ step }) => step)).map((step) => ({ number, step })),
  );
  const estimated = leaves.flatMap(({ number, estimates }) =>
    estimates.map((estimate) => ({ number, ...estimate })),
  );
  const unknown = estimated.filter(({ step }) => !codes.includes(step));
  const negative = estimated.filter(
    ({ optimistic, realistic, pessimistic }) => Math.min(optimistic, realistic, pessimistic) < 0,
  );
  const disordered = estimated.filter(
    ({ optimistic, realistic, pessimistic }) =>
      !(optimistic <= realistic && realistic <= pessimistic),
  );
  const enormous = estimated.filter(
    ({ optimistic, realistic, pessimistic }) =>
      Math.max(optimistic, realistic, pessimistic) > mostDays,
  );
  const big = leaves
    .map(({ number, estimates }) => ({
      number,
      days: itemDays(estimates, estimating),
    }))
    // Weighted sums of exact limits may land a hair above them.
    .filter(({ days }) => days > maxDays + estimateDrift);
  const parents = workItems.filter(
    (entry) => !leaves.includes(entry) && entry.estimates.length > 0,
  );
  return [
    ...problemsOf('leaf-without-evidence', bare, ({ number }) => `${number} has no evidence`),
    ...problemsOf(
      'missing-estimate',
      lacking,
      ({ number, missing }) =>
        `${number} has no estimate${missing.length === 0 ? '' : ` of ${missing.join(', ')}`}`,
    ),
    ...problemsOf(
      'repeated-estimate',
      twice,
      ({ number, step }) => `${number} estimates ${step} more than once`,
    ),
    ...problemsOf(
      'estimate-of-unknown-step',
      unknown,
      ({ number, step }) => `${number} estimates ${step}, which is not a step of the plan`,
    ),
    ...problemsOf(
      'negative-estimate',
      negative,
      ({ number, step }) => `${number} estimates ${step} below 0`,
    ),
    ...problemsOf(
      'estimate-order',
      disordered,
      ({ number, step }) =>
        `${number} does not estimate ${step} as optimistic, realistic and pessimistic in that order`,
    ),
    ...problemsOf(
      'estimate-too-big',
      enormous,
      ({ number, step }) =>
        `${number} estimates ${step} at more than the ${String(mostDays)} days the platform takes`,
    ),
    ...problemsOf(
      'leaf-too-big',
      big,
      ({ number, days }) =>
        `${number} is ${String(days)} days, its steps rounded by ${estimating.rounding}; a leaf is at most ${String(maxDays)}`,
    ),
    ...problemsOf(
      'parent-estimate',
      parents,
      ({ number }) => `${number} has items under it, so it has no estimate of its own`,
    ),
  ];
}

/** What is wrong with the steps of a draft. The platform compares titles trimmed, letter by letter. */
export function judgeSteps({ steps }: PuniPlanDraftWork): readonly PuniPlanDraftProblem[] {
  const codes = steps.map(({ code }) => code);
  return [
    ...problemsOf(
      'step-code',
      codes.filter((code) => !isStepCode(code)),
      (code) => `${code} is not a step code the platform can hold`,
    ),
    ...problemsOf(
      'repeated-step-code',
      repeatedIn(codes),
      (code) => `the step code ${code} is repeated`,
    ),
    ...problemsOf(
      'repeated-step-title',
      repeatedIn(steps.map(({ title }) => title.trim())),
      (title) => `the step title ${title} is repeated`,
    ),
  ];
}

/** Whether `value` is a whole number from `least` that the platform keeps exactly. */
const isWhole = (value: number, least: number) => Number.isSafeInteger(value) && value >= least;

/** What of a draft the platform would refuse, which nothing could mend once the plan is filed. */
export function judgeLimits({
  steps,
  workItems,
  estimating,
}: PuniPlanDraftWork): readonly PuniPlanDraftProblem[] {
  const names = [
    ...steps.map(({ code, title }) => ({ what: `the title of ${code}`, name: title })),
    ...workItems.map(({ number, name }) => ({ what: `the name of ${number}`, name })),
    ...workItems.flatMap(({ number, type }) =>
      type === undefined ? [] : [{ what: `the type of ${number}`, name: type }],
    ),
  ];
  const counts = workItems.flatMap(({ number, estimates }) =>
    estimates.filter(({ tokens = 0 }) => !isWhole(tokens, 0)).map(({ step }) => ({ number, step })),
  );
  const priorities = workItems.filter(({ priority = 1 }) => !isWhole(priority, 1));
  const weights = areWeights(estimating.pertWeights) ? [] : [estimating.pertWeights];
  return [
    ...problemsOf(
      'blank-name',
      names.filter(({ name }) => name.trim() === ''),
      ({ what }) => `${what} is blank`,
    ),
    ...problemsOf(
      'token-count',
      counts,
      ({ number, step }) => `the tokens of ${number} for ${step} are not a whole number from 0`,
    ),
    ...problemsOf(
      'priority',
      priorities,
      ({ number }) => `the priority of ${number} is not a whole number from 1`,
    ),
    ...problemsOf(
      'pert-weights',
      weights,
      () => 'the PERT weights must be from 0, with a sum above 0',
    ),
  ];
}

import { isStepCode } from '@puni-monorepo/shared-workflow';
import { type Problem, problemsOf, repeatedIn } from './draft-problem';
import { leavesOf, type Work, type WorkItem } from './tree-checks';

type Estimating = Work['estimating'];
type Estimate = WorkItem['estimates'][number];

const sumOf = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);

/** Whether the platform takes `weights`: none negative, and a sum it can divide by. */
function areWeights({ optimistic, realistic, pessimistic }: Estimating['pertWeights']): boolean {
  const weights = [optimistic, realistic, pessimistic];
  const sum = sumOf(weights);
  return weights.every((weight) => weight >= 0) && Number.isFinite(sum) && sum > 0;
}

/** The most days the platform takes for any one point of an estimate. */
const mostDays = 44_739_242;

/** How far from a whole number of days a figure still counts as that number, since a weighted mean leaves bits behind. */
const drift = 1e-9;

/** The days of `estimate` by the plan's own method, before any rounding; none by weights it cannot use. */
function daysOf(estimate: Estimate, { method, pertWeights }: Estimating): number {
  if (method !== 'pert') return estimate[method];
  if (!areWeights(pertWeights)) return 0;
  const { optimistic, realistic, pessimistic } = pertWeights;
  const weighted =
    optimistic * estimate.optimistic +
    realistic * estimate.realistic +
    pessimistic * estimate.pessimistic;
  return weighted / (optimistic + realistic + pessimistic);
}

/** The days the platform counts for `estimate`: rounded by the plan's own rule, before the steps are added up. */
function chargedDays(estimate: Estimate, estimating: Estimating): number {
  const days = daysOf(estimate, estimating);
  if (estimating.rounding === 'exact') return days;
  const whole = Math.round(days);
  return Math.abs(days - whole) < drift ? whole : Math[estimating.rounding](days);
}

/** What is wrong with the leaves of a draft, none of which may be estimated at more than `maxDays`, and with its parents. */
export function judgeLeaves(
  { workItems, steps, estimating }: Work,
  maxDays: number,
): readonly Problem[] {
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
      days: sumOf(estimates.map((estimate) => chargedDays(estimate, estimating))),
    }))
    // Weighted sums of exact limits may land a hair above them.
    .filter(({ days }) => days > maxDays + drift);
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
export function judgeSteps({ steps }: Work): readonly Problem[] {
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
export function judgeLimits({ steps, workItems, estimating }: Work): readonly Problem[] {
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

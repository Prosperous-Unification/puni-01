import type { PuniPlanDraft } from './plan-document';

type Estimating = PuniPlanDraft['estimating'];
type Estimate = Pick<
  PuniPlanDraft['workItems'][number]['estimates'][number],
  'optimistic' | 'realistic' | 'pessimistic'
>;

/** The number of the parent of `number`, or none for one at the top. */
export function parentOf(number: string): string | undefined {
  const at = number.lastIndexOf('.');
  return at === -1 ? undefined : number.slice(0, at);
}

/** The items no other item is under. */
export function leavesOf<Item extends { readonly number: string }>(
  items: readonly Item[],
): readonly Item[] {
  const parents = new Set(items.map(({ number }) => parentOf(number)));
  return items.filter(({ number }) => !parents.has(number));
}

const sumOf = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);

/** Whether the platform takes `weights`: none negative, and a sum it can divide by. */
export function areWeights({
  optimistic,
  realistic,
  pessimistic,
}: Estimating['pertWeights']): boolean {
  const weights = [optimistic, realistic, pessimistic];
  const sum = sumOf(weights);
  return weights.every((weight) => weight >= 0) && Number.isFinite(sum) && sum > 0;
}

/** How far from a whole number of days a figure still counts as that number, since a weighted mean leaves bits behind. */
export const estimateDrift = 1e-9;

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
  return Math.abs(days - whole) < estimateDrift ? whole : Math[estimating.rounding](days);
}

/** The days the platform counts for an item estimated at `estimates`: those of all its steps. */
export function itemDays(estimates: readonly Estimate[], estimating: Estimating): number {
  return sumOf(estimates.map((estimate) => chargedDays(estimate, estimating)));
}

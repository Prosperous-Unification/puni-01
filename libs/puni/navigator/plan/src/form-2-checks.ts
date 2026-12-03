import { needsOwner } from '@puni-monorepo/shared-points';
import { notInSource, type PlanForm2 } from '@puni-monorepo/shared-records';
import { type Problem, problemsOf, repeatedIn } from './draft-problem';
import { judgeWork } from './draft-checks';

type Accepted = Extract<PlanForm2, { readonly outcome: 'accepted' }>;
type Item = Accepted['plan']['workItems'][number];
type Judged = Pick<PlanForm2, 'points' | 'reshaped'> & { readonly plan: Accepted['plan'] };

/** Whether `list` names anything, or says why it names nothing. */
function isSaid(list: readonly unknown[] | { readonly none: string } | undefined): boolean {
  if (list === undefined) return false;
  if ('none' in list) return list.none.trim() !== '';
  return list.length > 0;
}

/** Whether `point` has an impact, and a chance for each of its options and nothing else. */
function isScored({ impact, forecast, options }: Judged['points'][number]): boolean {
  if (impact === undefined || forecast === undefined) return false;
  const weighed = forecast.map(({ option }) => option);
  return weighed.length === options.length && options.every(({ id }) => weighed.includes(id));
}

/** Whether a reshaped plan says of `part` that its source lacks it. */
function isMissingInSource(
  part: readonly unknown[] | { readonly none: string } | undefined,
  reshaped: boolean,
): boolean {
  return reshaped && part !== undefined && 'none' in part && part.none === notInSource;
}

/** What is wrong with how `leaf` says what it changes, proves and documents. */
function judgeLeaf(leaf: Item, reshaped: boolean): readonly Problem[] {
  const { number, delivery, touches, tests, docs } = leaf;
  const isPr = delivery === 'pr';
  const problems: Problem[] = [];
  const add = (isWrong: boolean, code: Problem['code'], reason: string) => {
    if (isWrong) problems.push({ code, reason: `${number} ${reason}` });
  };
  add(
    isPr && touches.length === 0 && !reshaped,
    'leaf-without-touches',
    'names no path it touches',
  );
  add(
    !isSaid(tests),
    'leaf-without-tests',
    'names no test and what it proves, and does not say why none',
  );
  add(!isSaid(docs), 'leaf-without-docs', 'names no documentation, and does not say why none');
  add(
    !isPr && (leaf.result ?? '').trim() === '',
    'leaf-without-result',
    `is a ${delivery} and names no result that can be looked at`,
  );
  return problems;
}

/**
 * What is wrong with a plan of form 2, of which a leaf may be at most `maxDays`: the work as in form 1, every point scored and
 * settled, every requirement with a scenario and a leaf, every component with a leaf, and for each
 * leaf what it touches, tests and documents. A reshaped plan says of a part its source lacks that it does.
 */
export function judgeForm2(
  { points, plan, reshaped }: Judged,
  maxDays: number,
): readonly Problem[] {
  const { workItems, design, finalReview } = plan;
  const given = workItems.map(({ type, priority, ...entry }) => ({
    ...entry,
    traces: [],
    ...(type === null ? {} : { type }),
    ...(priority === null ? {} : { priority }),
  }));
  const parents = new Set(
    workItems.flatMap(({ number }) => {
      const at = number.lastIndexOf('.');
      return at === -1 ? [] : [number.slice(0, at)];
    }),
  );
  const leaves = workItems.filter(({ number }) => !parents.has(number));
  const traced = leaves.flatMap(({ traces }) => traces);
  const isTraced = (kind: string, id: string) =>
    traced.some((trace) => trace.kind === kind && trace.id === id);
  const ids = {
    point: points.map(({ id }) => id),
    requirement: design.requirements.map(({ id }) => id),
    component: design.components.map(({ id }) => id),
  };
  const dangling = workItems.flatMap(({ number, traces }) =>
    traces.flatMap(({ kind, id }) =>
      kind === 'goal' || (id !== undefined && ids[kind].includes(id))
        ? []
        : [{ number, what: `${kind} ${id ?? 'without an id'}` }],
    ),
  );
  const assumed = points.flatMap(({ id, assumes = [] }) =>
    assumes.flatMap(({ point, option }) => {
      const found = points.find((other) => other.id === point);
      return found?.options.some((one) => one.id === option) === true
        ? []
        : [{ id, what: `${option} of ${point}` }];
    }),
  );
  return [
    ...judgeWork({ ...plan, workItems: given }, maxDays),
    ...problemsOf(
      'point-without-options',
      points.filter(({ options }) => !reshaped && (options.length < 2 || options.length > 5)),
      ({ id }) => `the point ${id} needs 2 to 5 options`,
    ),
    ...problemsOf(
      'point-without-score',
      points.filter((point) => !reshaped && !isScored(point)),
      ({ id }) => `the point ${id} needs an impact and a chance for each of its options`,
    ),
    ...problemsOf(
      'point-without-resolution',
      points.filter(needsOwner),
      ({ id }) => `the point ${id} has no resolution`,
    ),
    ...problemsOf(
      'unknown-point',
      assumed,
      ({ id, what }) => `the point ${id} assumes ${what}, which is not in the plan`,
    ),
    ...problemsOf(
      'requirement-without-scenario',
      design.requirements.filter(({ scenarios }) => scenarios.length === 0),
      ({ id }) => `the requirement ${id} has no scenario`,
    ),
    ...problemsOf(
      'requirement-without-leaf',
      design.requirements.filter(({ id }) => !isTraced('requirement', id)),
      ({ id }) => `no leaf traces the requirement ${id}`,
    ),
    ...problemsOf(
      'component-without-leaf',
      design.components.filter(({ id }) => !isTraced('component', id)),
      ({ id }) => `no leaf traces the component ${id}`,
    ),
    ...problemsOf(
      'repeated-id',
      [...repeatedIn(ids.point), ...repeatedIn(ids.requirement), ...repeatedIn(ids.component)],
      (id) => `the id ${id} is repeated`,
    ),
    ...problemsOf(
      'unresolved-trace',
      dangling,
      ({ number, what }) => `${number} traces ${what}, which is not in the plan`,
    ),
    ...leaves.flatMap((leaf) => judgeLeaf(leaf, reshaped)),
    ...problemsOf(
      'plan-without-review-template',
      finalReview === undefined && !reshaped ? ['plan'] : [],
      () => 'the plan names no template for its final review',
    ),
  ];
}

/** Why a build cannot start `document`, beyond what makes a plan invalid: what a reshaped plan may lack, a build needs, but for the options and scores of its points. */
export function judgeBuildable(document: Judged): readonly Problem[] {
  const { workItems } = document.plan;
  const lacking = workItems.filter(
    ({ tests, docs }) => isMissingInSource(tests, true) || isMissingInSource(docs, true),
  );
  return [
    ...judgeForm2({ ...document, reshaped: false }, Infinity).filter(
      ({ code }) =>
        !document.reshaped || (code !== 'point-without-options' && code !== 'point-without-score'),
    ),
    ...problemsOf(
      'leaf-without-tests',
      lacking,
      ({ number }) => `${number} still lacks tests or documentation its source did not have`,
    ),
  ];
}

import { testReferenceOf, testSelectorOf } from './contract';
import { leafPathProblems } from './leaf-schedule';
import {
  calibratePoints,
  needsOwner,
  planConfidence,
  pointOptionsProblem,
  recordedPointScoreProblem,
  type PuniWorkflowPoint,
  relationProblems,
  statusOf,
} from '@puni-monorepo/shared-points';
import { inPercent, notInSource, type PuniPlanForm2 } from '@puni-monorepo/shared-records';
import { type PuniPlanDraftProblem, problemsOf, repeatedIn } from './draft-problem';
import { judgeWork } from './draft-checks';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';

type Accepted = Extract<PuniPlanForm2, { readonly outcome: 'accepted' }>;
type Item = Accepted['plan']['workItems'][number];
type Judged = Pick<PuniPlanForm2, 'reshaped'> &
  Partial<
    Pick<PuniPlanForm2, 'schema' | 'confidence' | 'calibration' | 'replaces' | 'rounds' | 'outcome'>
  > & {
    readonly plan: Accepted['plan'];
    readonly points: readonly PuniWorkflowPoint[];
  };
type Judgeable = Judged['points'][number];

const isText = (text: string): boolean => text.trim() !== '';

function isSaid(
  list:
    | readonly (string | { readonly name: string; readonly proves: string })[]
    | { readonly none: string }
    | undefined,
): boolean {
  if (list === undefined) return false;
  if ('none' in list) return isText(list.none);
  return (
    list.length > 0 &&
    list.every((entry) =>
      typeof entry === 'string' ? isText(entry) : isText(entry.name) && isText(entry.proves),
    )
  );
}

/** A `puni.plan/6` share read as a percentage may be off by a rounding. */
const isSame = (a: number | undefined, b: number | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && Math.abs(a - b) < 1e-7);

type Calibration = NonNullable<Judged['calibration']>;

const isSameCalibration = (kept: Calibration, made: Calibration): boolean =>
  kept.brier.of === made.brier.of &&
  (kept.brier.score === null
    ? made.brier.score === null
    : made.brier.score !== null && isSame(kept.brier.score, made.brier.score)) &&
  JSON.stringify(kept.recommended) === JSON.stringify(made.recommended);

function isForecastTrue(point: Judgeable, reshaped: boolean, legacy: boolean): boolean {
  if (!legacy && point.other !== undefined) return recordedPointScoreProblem(point) === undefined;
  const { forecast, recommended, confidence } = point;
  if (forecast === undefined) {
    return reshaped || (recommended === undefined && confidence === undefined);
  }
  const total = forecast.reduce((sum, { chance }) => sum + chance, 0);
  if (total > 100 + 1e-7) return false;
  const best = Math.max(...forecast.map(({ chance }) => chance));
  const leaders = forecast.filter(({ chance }) => isSame(chance, best));
  // Another answer's chance is rebuilt from the rest, so a tie with it may be off by a rounding.
  const leader = leaders.length === 1 && best > 100 - total + 1e-7 ? leaders[0] : undefined;
  return leader?.option === recommended && isSame(leader?.chance, confidence);
}

function isChoiceTrue({ options, resolution }: Judgeable, reshaped: boolean): boolean {
  if (resolution?.outcome !== 'chosen' || (reshaped && options.length === 0)) return true;
  const chosen = options.find(({ id }) => id === resolution.option);
  return chosen !== undefined && (resolution.undo === true || resolution.effect === chosen.effect);
}

function isScored({ impact, forecast, options }: Judged['points'][number]): boolean {
  if (impact === undefined || forecast === undefined) return false;
  const weighed = forecast.map(({ option }) => option);
  return weighed.length === options.length && options.every(({ id }) => weighed.includes(id));
}

function isMissingInSource(
  part: readonly unknown[] | { readonly none: string } | undefined,
): boolean {
  return part !== undefined && 'none' in part && part.none === notInSource;
}

function judgeLeaf(leaf: Item, reshaped: boolean): readonly PuniPlanDraftProblem[] {
  const { number, delivery, touches, tests, docs } = leaf;
  const isPr = delivery === 'pr';
  const problems: PuniPlanDraftProblem[] = [];
  const add = (isWrong: boolean, code: PuniPlanDraftProblem['code'], reason: string) => {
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

function executionProblems(
  leaf: Item,
  usage: 'execution' | 'record',
): readonly PuniPlanDraftProblem[] {
  const reasons = usage === 'execution' ? [...leafPathProblems(leaf)] : [];

  if (leaf.tests !== undefined && !('none' in leaf.tests)) {
    leaf.tests.forEach((test, index) => {
      const reference = testReferenceOf(test);
      if (
        usage === 'record' &&
        !('problem' in reference) &&
        reference.expect === undefined &&
        reference.expectedCase === undefined
      )
        return;
      const selector = 'problem' in reference ? reference : testSelectorOf(reference);
      if ('problem' in selector)
        reasons.push(`${leaf.number} tests[${String(index)}].${selector.problem}`);
    });
  }
  return reasons.map((reason) => ({ code: 'leaf-declaration', reason }));
}

/**
 * A draft in a run is judged before the run restamps its points, so it is given no `rounds`. A
 * `puni.plan/6` document is judged with its scores as percentages. Rules pins before scored record points check the
 * option count and derive the other weight from the forecast. A filed draft may keep points open.
 * Historical records can describe tests in prose. Draft verification and build admission require executable names.
 */
export function judgeForm2(
  document: Judged,
  maxDays: number,
  mode: 'current' | 'legacy' | 'executable' = 'current',
): readonly PuniPlanDraftProblem[] {
  const { points, confidence } = inPercent(document);
  const legacy = mode === 'legacy';
  const { plan, reshaped, calibration, replaces, rounds } = document;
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
  const draft = digestOfDraft(plan);
  const misstated = (rounds === undefined ? [] : points).flatMap((point) => {
    const derived = statusOf(point, draft);
    return point.status === undefined || point.status === derived
      ? []
      : [{ id: point.id, kept: point.status, derived }];
  });
  const roundIds = new Set((rounds ?? []).map(({ id }) => id));
  const unstamped =
    rounds === undefined
      ? []
      : points.flatMap(({ id, addedIn, resolution }) =>
          [
            ...(addedIn === undefined ? [] : [{ id, what: 'was added in', round: addedIn }]),
            ...(resolution?.round === undefined
              ? []
              : [{ id, what: 'was resolved in', round: resolution.round }]),
          ].filter(({ round }) => !roundIds.has(round)),
        );
  return [
    ...judgeWork({ ...plan, workItems: given }, maxDays),
    ...problemsOf(
      'point-status',
      misstated,
      ({ id, kept, derived }) =>
        `the point ${id} is kept as ${kept}, but what it holds makes it ${derived}`,
    ),
    ...problemsOf(
      'unknown-round',
      unstamped,
      ({ id, what, round }) =>
        `the point ${id} ${what} the round ${round}, which the plan does not hold`,
    ),
    ...problemsOf(
      'point-without-options',
      reshaped
        ? []
        : points.flatMap((point) => {
            const count = point.options.length;
            const problem = legacy
              ? count < 2 || count > 5
                ? 'needs 2 to 5 options'
                : undefined
              : pointOptionsProblem(point);
            return problem === undefined ? [] : [{ id: point.id, problem }];
          }),
      ({ id, problem }) => `the point ${id} ${problem}`,
    ),
    ...problemsOf(
      'point-without-score',
      points.filter((point) => !reshaped && !isScored(point)),
      ({ id }) => `the point ${id} needs an impact and a chance for each of its options`,
    ),
    ...problemsOf(
      'point-forecast',
      points.filter((point) => !isForecastTrue(point, reshaped, legacy)),
      ({ id }) =>
        `the forecast of the point ${id} adds to more than 100%, or its recommendation or confidence is not what its chances make`,
    ),
    ...problemsOf(
      'point-choice',
      points.filter((point) => !isChoiceTrue(point, reshaped)),
      ({ id }) => `the point ${id} chose an option it does not offer, or with another effect`,
    ),
    ...problemsOf(
      'plan-derived',
      [
        ...(confidence === undefined || isSame(confidence, planConfidence(points))
          ? []
          : ['confidence']),
        ...(calibration === undefined || isSameCalibration(calibration, calibratePoints(points))
          ? []
          : ['calibration']),
      ],
      (what) => `the ${what} of the plan is not what its points make`,
    ),
    ...problemsOf(
      'reshaped-without-source',
      reshaped && replaces?.length === 0 ? ['plan'] : [],
      () => 'the plan is reshaped but replaces no plan whose parts it could lack',
    ),
    ...problemsOf(
      'replaced-without-disposition',
      (replaces ?? []).filter(
        ({ path }) => !plan.dispositions.some(({ from }) => from.ref.path === path),
      ),
      ({ path }) => `nothing says what became of the work of ${path}, which the plan replaces`,
    ),
    ...problemsOf(
      'point-without-resolution',
      document.outcome === 'draft' ? [] : points.filter(needsOwner),
      ({ id }) => `the point ${id} has no resolution`,
    ),
    ...problemsOf(
      'unknown-point',
      assumed,
      ({ id, what }) => `the point ${id} assumes ${what}, which is not in the plan`,
    ),
    ...problemsOf('point-relation', relationProblems(points), (problem) => problem),
    ...problemsOf(
      'unknown-point',
      [...design.requirements, ...design.components].flatMap(({ id, points: named = [] }) =>
        named.filter((point) => !ids.point.includes(point)).map((point) => ({ id, point })),
      ),
      ({ id, point }) => `${id} rests on the point ${point}, which is not in the plan`,
    ),
    ...problemsOf(
      'requirement-without-scenario',
      design.requirements.filter(
        ({ scenarios }) => scenarios.length === 0 || !scenarios.every(isText),
      ),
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
    ...leaves.flatMap((leaf) =>
      executionProblems(leaf, mode === 'executable' ? 'execution' : 'record'),
    ),
    ...problemsOf(
      'plan-without-review-template',
      finalReview === undefined && !reshaped ? ['plan'] : [],
      () => 'the plan names no template for its final review',
    ),
  ];
}

const pointScoreCodes = new Set<PuniPlanDraftProblem['code']>([
  'point-without-options',
  'point-without-score',
  'point-forecast',
  'point-choice',
]);

export function judgeBuildable(document: Judged): readonly PuniPlanDraftProblem[] {
  const { workItems } = document.plan;
  const lacking = workItems.filter(
    ({ tests, docs }) => isMissingInSource(tests) || isMissingInSource(docs),
  );
  const resultless = workItems.filter(
    (leaf) => leaf.delivery !== 'pr' && leaf.result === notInSource,
  );
  return [
    ...judgeForm2({ ...document, reshaped: false }, Infinity, 'executable').filter(
      ({ code }) => !document.reshaped || !pointScoreCodes.has(code),
    ),
    ...problemsOf(
      'leaf-without-tests',
      lacking,
      ({ number }) => `${number} still lacks tests or documentation its source did not have`,
    ),
    ...problemsOf(
      'leaf-without-result',
      resultless,
      ({ number }) => `${number} still lacks the result its source did not name`,
    ),
  ];
}

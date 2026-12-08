import { describe, expect, test } from 'bun:test';
import type { PuniReplyOrigin } from '@puni-monorepo/shared-workflow';
import type { PuniWorkflowPoint } from './point';
import { scorerProblem } from './scorer';
import { calibratePoints, isBlockingPoint, planConfidence, rankedForOwner } from './weighing';

const point = (id: string, over: Partial<PuniWorkflowPoint> = {}): PuniWorkflowPoint => ({
  id,
  kind: 'decision',
  title: id,
  criteria: [],
  evidence: [],
  options: [],
  impact: 5,
  forecast: [
    { option: 'a', chance: 0.8 },
    { option: 'b', chance: 0.1 },
  ],
  recommended: 'a',
  confidence: 0.8,
  ...over,
});
const answered = (
  over: Partial<NonNullable<PuniWorkflowPoint['resolution']>> = {},
): Partial<PuniWorkflowPoint> => ({
  resolution: {
    outcome: 'chosen',
    option: 'a',
    effect: 'none',
    reason: 'So.',
    by: 'owner',
    ...over,
  },
});
const blocker = { impact: 7, p: 0.7 };
const tied = { recommended: undefined, confidence: undefined };
const ids = (points: readonly PuniWorkflowPoint[]) => points.map(({ id }) => id);

describe('[p20] the confidence of a plan', () => {
  test('is the share of impact not at risk', () => {
    expect(planConfidence([point('f-1'), point('f-2', answered())])).toBeCloseTo(0.9);
  });
  test('counts a point without a recommendation as 0, and is 1 without points', () => {
    expect(planConfidence([point('f-1', tied)])).toBe(0);
    expect(planConfidence([])).toBe(1);
  });
  test('leaves out a point that no longer applies: dismissed, or assuming an option not chosen', () => {
    const live = point('f-1');
    const dismissed = point('f-2', answered({ outcome: 'dismissed', option: undefined }));
    const chosenB = point('f-3', answered({ option: 'b' }));
    const assumesA = point('f-4', { assumes: [{ point: 'f-3', option: 'a' }] });
    expect(planConfidence([live, dismissed])).toBeCloseTo(0.8);
    expect(planConfidence([live, chosenB, assumesA])).toBeCloseTo(0.9);
  });
});

describe('[p20] the order the owner is asked in', () => {
  test('is blockers, importance, then the lower id, without what is settled', () => {
    const points = [
      point('f-10'),
      point('f-9'),
      point('f-3', { impact: 6 }),
      point('f-4', { ...tied, impact: 1 }),
      point('f-5', answered()),
    ];
    expect(ids(rankedForOwner(points, blocker))).toEqual(['f-4', 'f-3', 'f-9', 'f-10']);
  });
  test('puts nothing before what it assumes', () => {
    const points = [
      point('f-1', { impact: 9, assumes: [{ point: 'f-2', option: 'a' }] }),
      point('f-2', { impact: 1, assumes: [{ point: 'f-3', option: 'a' }] }),
      point('f-3', { impact: 2 }),
    ];
    expect(ids(rankedForOwner(points, blocker))).toEqual(['f-3', 'f-2', 'f-1']);
  });
  test('ends where points assume each other', () => {
    const points = [
      point('f-1', { assumes: [{ point: 'f-2', option: 'a' }] }),
      point('f-2', { assumes: [{ point: 'f-1', option: 'a' }] }),
    ];
    expect(ids(rankedForOwner(points, blocker))).toEqual(['f-2', 'f-1']);
  });
  test('takes a high impact with a low confidence for a blocker, at the limits given', () => {
    expect(isBlockingPoint(point('f-1', { impact: 7, confidence: 0.69 }), blocker)).toBe(true);
    expect(isBlockingPoint(point('f-1', { impact: 7, confidence: 0.7 }), blocker)).toBe(false);
    expect(isBlockingPoint(point('f-1', { impact: 6, confidence: 0.1 }), blocker)).toBe(false);
  });
});

describe('[p30] forecasts held against the owner', () => {
  test('are measured over what the owner answered', () => {
    const points = [
      point('f-1', answered()),
      point('f-2', answered({ outcome: 'other', option: undefined })),
      point('f-3', answered({ by: 'rule' })),
      point('f-4', answered({ outcome: 'deferred', option: undefined })),
      point('f-5'),
    ];
    const { brier, recommended } = calibratePoints(points);
    expect(recommended).toEqual({ hits: 1, of: 2 });
    expect(brier.of).toBe(2);
    expect(brier.score).toBeCloseTo((0.04 + 0.01 + 0.01 + (0.64 + 0.01 + 0.81)) / 2);
  });
  test('count no hit where nothing was recommended, though the chosen option leads by a rounding', () => {
    const forecast = [
      { option: 'a', chance: 0.4 },
      { option: 'b', chance: 0.2 },
    ];
    const tie = point('f-1', { ...answered(), ...tied, forecast });
    expect(calibratePoints([tie]).recommended).toEqual({ hits: 0, of: 1 });
  });
  test('have no measure where the owner answered none', () => {
    expect(calibratePoints([point('f-1')]).brier).toEqual({ score: null, of: 0 });
  });
});

describe('[p20] who scores', () => {
  const by = (...models: readonly string[]): PuniReplyOrigin => ({
    kind: 'performed',
    tries: models.map((model, index) => ({
      strategy: 'cli',
      agent: `profile-${String(index)}`,
      model,
      tokens: { input: 1, output: 1 },
    })),
  });
  test('is another model than any author, whatever the profiles are called', () => {
    expect(scorerProblem([by('one'), by('two')], by('other', 'two'))).toContain('two');
    expect(scorerProblem([by('one')], by('two'))).toBeUndefined();
  });
  test('is another model however its name is written: an alias, a full id or a provider prefix', () => {
    expect(scorerProblem([by('opus')], by('claude-opus-5-5'))).toContain('claude-opus-5-5');
    expect(scorerProblem([by('claude-sonnet-4-5-20250929')], by('Sonnet'))).toContain('Sonnet');
    expect(scorerProblem([by('us.anthropic.claude-haiku-4-5-v1:0')], by('haiku'))).toContain(
      'haiku',
    );
    expect(scorerProblem([by('claude-opus-5-5[1m]')], by('anthropic/claude-opus-5-5'))).toContain(
      'anthropic/claude-opus-5-5',
    );
    expect(scorerProblem([by('opus')], by('sonnet'))).toBeUndefined();
    expect(scorerProblem([by('claude-opus-4-1')], by('claude-opus-5-5'))).toBeUndefined();
  });
  test('goes by the try that gave the reply', () => {
    expect(scorerProblem([by('two', 'one')], by('two'))).toBeUndefined();
  });
  test('cannot be told apart where a round was handed out', () => {
    expect(scorerProblem([{ kind: 'handedOut' }], by('one'))).toBeUndefined();
    expect(scorerProblem([by('one')], { kind: 'handedOut' })).toBeUndefined();
  });
});

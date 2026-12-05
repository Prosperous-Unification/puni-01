const run = { id: 'r', startedAt: '2031-04-07T00:00:00Z', endedAt: '2031-04-07T00:00:00Z' };

/** The data of a plan of form 2 its owner accepted, valid by `judgeForm2`, with one estimated leaf, `010`, that names a test and a page. */
export const acceptedPlan = {
  ...{ schema: 'puni.plan/2', revision: 1, run, replaces: [], reshaped: false },
  ...{ size: 'normal', settings: {}, rounds: [], reviews: [], points: [], confidence: 1 },
  calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
  outcome: 'accepted',
  acceptance: { kind: 'owner', digest: 'a'.repeat(64), by: { kind: 'person', id: 'owner' } },
  plan: {
    record: { title: 'Ship it', topics: 'ship', summary: 'Ship it.' },
    ...{ goal: 'Ship it.', steps: [{ code: 'build', title: 'Build' }], dispositions: [] },
    estimating: {
      ...{ method: 'pert', rounding: 'exact', depReach: 'whole-item' },
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    },
    workItems: [
      {
        ...{ number: '010', name: 'Ship', type: null, notes: '', evidence: ['shown'] },
        ...{ delivery: 'pr', dependsOn: [], priority: null, traces: [] },
        estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 2 }],
        touches: ['libs/a'],
        tests: [{ name: 'libs/a/a.test.ts', proves: 'it ships' }],
        docs: ['wiki/a.md'],
      },
    ],
    scope: { includes: [], leavesOut: [] },
    design: {
      ...{ overview: 'A.', requirements: [], components: [] },
      ...{ interfaces: [], risks: [], leftOut: [] },
    },
    finalReview: { id: 'code-quality', version: '1' },
    mayMerge: true,
  },
};

/** The body of a record holding `held` as its data. */
export function completedPlanBody(held: object): string {
  return `# A\n\n\`\`\`json puni-data\n${JSON.stringify(held, null, 2)}\n\`\`\``;
}

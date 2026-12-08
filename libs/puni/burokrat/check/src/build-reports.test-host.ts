const run = {
  ...{ id: 'r', workflow: 'plan', definitionDigest: 'd'.repeat(64) },
  ...{ startedAt: '2031-04-07T00:00:00Z', endedAt: '2031-04-07T00:00:00Z' },
};

export const acceptedPlan = {
  ...{ schema: 'puni.plan/7', revision: 1, run, replaces: [], reshaped: false },
  ...{ size: 'normal', settings: {}, rounds: [], reviews: [], points: [], confidence: 100 },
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

export function completedPlanBody(held: object): string {
  return `# A\n\n\`\`\`json puni-data\n${JSON.stringify(held, null, 2)}\n\`\`\``;
}

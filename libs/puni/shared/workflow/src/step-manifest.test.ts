import { describe, expect, test } from 'bun:test';
import type { WorkflowDefinition } from './contract';
import { describeWorkflow } from './description';
import { matchSteps, readStepManifest, type StepManifest } from './step-manifest';

const run = () => Promise.resolve(null);

/** A change done as dev then qa, with plumbing between them that does no step. */
const change: WorkflowDefinition<unknown> = {
  name: 'change',
  description: 'Develop and test a change.',
  inputs: {},
  tasks: {
    dev: { step: { code: 'dev', title: 'Develop' }, run },
    build: { needs: ['dev'], run },
    qa: { needs: ['build'], step: { code: 'qa', title: 'Test' }, run },
  },
};

const manifest: StepManifest = {
  version: 1,
  project: { id: 'shop', revision: 4 },
  default: ['dev'],
  types: [
    { workItemTypeId: 'feature', codes: ['qa'] },
    { workItemTypeId: 'docs', codes: ['review'] },
  ],
};

describe('matching a workflow to the steps a WBS leaf resolves', () => {
  test('a type whose leaf resolves the same codes, chained in step order, matches', () => {
    expect(matchSteps(describeWorkflow(change), manifest, 'feature')).toEqual({
      matches: true,
      projectId: 'shop',
      projectRevision: 4,
      workItemTypeId: 'feature',
      resolvedCodes: ['dev', 'qa'],
      missingCodes: [],
      unknownCodes: [],
      isChainInStepOrder: true,
    });
  });

  test('missing and unknown codes, and an untyped leaf resolving the default codes alone', () => {
    expect(matchSteps(describeWorkflow(change), manifest, 'docs')).toMatchObject({
      matches: false,
      resolvedCodes: ['dev', 'review'],
      missingCodes: ['review'],
      unknownCodes: ['qa'],
    });
    expect(matchSteps(describeWorkflow(change), manifest)).toMatchObject({
      matches: false,
      resolvedCodes: ['dev'],
      unknownCodes: ['qa'],
    });
  });

  test('steps that branch, or follow another order, are not the chain the platform holds', () => {
    const branching: WorkflowDefinition<unknown> = {
      ...change,
      tasks: {
        dev: { step: { code: 'dev', title: 'Develop' }, run },
        qa: { step: { code: 'qa', title: 'Test' }, run },
      },
    };
    const reversed: WorkflowDefinition<unknown> = {
      ...change,
      tasks: {
        qa: { step: { code: 'qa', title: 'Test' }, run },
        dev: { needs: ['qa'], step: { code: 'dev', title: 'Develop' }, run },
      },
    };

    for (const workflow of [branching, reversed]) {
      expect(matchSteps(describeWorkflow(workflow), manifest, 'feature')).toMatchObject({
        matches: false,
        missingCodes: [],
        unknownCodes: [],
        isChainInStepOrder: false,
      });
    }
  });

  test('a file that is not a version 1 step manifest is named for what is wrong', () => {
    expect(readStepManifest(manifest)).toEqual({ manifest });
    expect(readStepManifest({ ...manifest, version: 2 })).toEqual({
      problem: 'is not a version 1 step manifest',
    });
    expect(readStepManifest({ ...manifest, project: { id: 'shop', revision: -1 } })).toEqual({
      problem: 'has no project id and whole revision from 0',
    });
    expect(readStepManifest({ ...manifest, default: [1] })).toEqual({
      problem: 'has default codes that are not strings',
    });
    expect(readStepManifest({ ...manifest, types: [{ codes: [] }] })).toEqual({
      problem: 'has a type that is not a work item type id and its codes',
    });
  });
});

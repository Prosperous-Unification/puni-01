import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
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

/** As the platform exports it: each type's list is its whole resolved list, in step order. */
const manifest: StepManifest = {
  version: 1,
  project: { id: 'shop', revision: 4 },
  default: ['dev'],
  types: [
    { workItemTypeId: 'feature', codes: ['dev', 'qa'] },
    { workItemTypeId: 'docs', codes: ['dev', 'review'] },
    { workItemTypeId: 'spike', codes: ['research', 'dev', 'qa'] },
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

  test("a type's own step may come before every-type ones; the order is the type's list", () => {
    const step = (code: string, needs: string[] = []) => ({
      needs,
      step: { code, title: code },
      run,
    });
    const chain = (codes: string[]) => ({
      ...change,
      tasks: Object.fromEntries(
        codes.map((code, at) => [code, step(code, at === 0 ? [] : [codes[at - 1] ?? ''])]),
      ),
    });

    expect(
      matchSteps(describeWorkflow(chain(['research', 'dev', 'qa'])), manifest, 'spike'),
    ).toMatchObject({
      matches: true,
      resolvedCodes: ['research', 'dev', 'qa'],
    });
    expect(
      matchSteps(describeWorkflow(chain(['dev', 'qa', 'research'])), manifest, 'spike'),
    ).toMatchObject({
      matches: false,
      isChainInStepOrder: false,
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

  test('a type the manifest does not list is refused, naming those it does', () => {
    throws(() => matchSteps(describeWorkflow(change), manifest, 'featur'), {
      message:
        'the step manifest of project shop has no work item type featur; its types: feature, docs, spike',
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

  test('a file that is not a step manifest the platform could export is named for what is wrong', () => {
    expect(readStepManifest(manifest)).toEqual({ manifest });
    for (const [changes, problem] of [
      [{ version: 2 }, 'is not a version 1 step manifest'],
      [{ project: { id: 'shop', revision: -1 } }, 'has no project id and whole revision from 0'],
      [{ project: { id: '', revision: 1 } }, 'has no project id and whole revision from 0'],
      [{ default: [1] }, 'has default codes that are not distinct strings'],
      [{ default: ['dev', 'dev'] }, 'has default codes that are not distinct strings'],
      [{ types: [{ codes: [] }] }, 'has a type without a work item type id'],
      [
        { types: [{ workItemTypeId: 'x', codes: ['a', 'a'] }] },
        'has codes of the type x that are not distinct strings',
      ],
      [
        {
          types: [
            { workItemTypeId: 'x', codes: [] },
            { workItemTypeId: 'x', codes: [] },
          ],
        },
        'lists the type x twice',
      ],
    ] as const) {
      expect(readStepManifest({ ...manifest, ...changes })).toEqual({ problem });
    }
  });
});

import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { PuniWorkflowDescription } from './contract';
import {
  describeGraphWorkflow,
  type PuniGraphWorkflow,
  type PuniWorkflowGraph,
} from './graph-description';
import { puniChannels, createTask } from './graph-tasks';
import { matchSteps, readStepManifest, type PuniWbsStepManifest } from './step-manifest';

const State = Annotation.Root({ ...puniChannels });
type Shape = typeof State.State;
type Update = typeof State.Update;

/** A run task `id`, doing the step `code` when it has one. */
const task = (id: string, code?: string) =>
  createTask<Shape, Update>(id, {
    ...(code === undefined ? {} : { step: { code, title: code } }),
    run: () => Promise.resolve({}),
  });

/** The description of the workflow `build` makes, refused loudly when puni cannot read it. */
function described(build: () => PuniWorkflowGraph): PuniWorkflowDescription {
  const workflow: PuniGraphWorkflow<null> = {
    name: 'change',
    description: 'Develop and test a change.',
    inputs: {},
    build,
  };
  const read = describeGraphWorkflow(workflow, null);
  if ('problem' in read) throw new Error(read.problem);
  return read.description;
}

/** Three tasks one after another, each `[id, code?]`. */
const line = (
  first: readonly [string, string?],
  second: readonly [string, string?],
  third: readonly [string, string?],
) =>
  described(() =>
    new StateGraph(State)
      .addNode(...task(...first))
      .addNode(...task(...second))
      .addNode(...task(...third))
      .addEdge(START, first[0])
      .addEdge(first[0], second[0])
      .addEdge(second[0], third[0])
      .addEdge(third[0], END),
  );

/** A change done as dev then qa, with plumbing between them that does no step. */
const change = line(['dev', 'dev'], ['build'], ['qa', 'qa']);

/** As the platform exports it: each type's list is its whole resolved list, in step order. */
const manifest: PuniWbsStepManifest = {
  version: 1,
  project: { id: 'shop', revision: 4 },
  default: ['dev'],
  types: [
    { workItemTypeId: 'feature', codes: ['dev', 'qa'] },
    { workItemTypeId: 'docs', codes: ['dev', 'review'] },
    { workItemTypeId: 'spike', codes: ['research', 'dev', 'qa'] },
  ],
};

describe('[p20] matching a workflow to the steps a WBS leaf resolves', () => {
  test('a type whose leaf resolves the same codes, chained in step order, matches', () => {
    expect(matchSteps(change, manifest, 'feature')).toEqual({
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
    expect(
      matchSteps(line(['research', 'research'], ['dev', 'dev'], ['qa', 'qa']), manifest, 'spike'),
    ).toMatchObject({
      matches: true,
      resolvedCodes: ['research', 'dev', 'qa'],
    });
    expect(
      matchSteps(line(['dev', 'dev'], ['qa', 'qa'], ['research', 'research']), manifest, 'spike'),
    ).toMatchObject({
      matches: false,
      isChainInStepOrder: false,
    });
  });

  test('missing and unknown codes, and an untyped leaf resolving the default codes alone', () => {
    expect(matchSteps(change, manifest, 'docs')).toMatchObject({
      matches: false,
      resolvedCodes: ['dev', 'review'],
      missingCodes: ['review'],
      unknownCodes: ['qa'],
    });
    expect(matchSteps(change, manifest)).toMatchObject({
      matches: false,
      resolvedCodes: ['dev'],
      unknownCodes: ['qa'],
    });
  });

  test('a type the manifest does not list is refused, naming those it does', () => {
    throws(() => matchSteps(change, manifest, 'featur'), {
      message:
        'the step manifest of project shop has no work item type featur; its types: feature, docs, spike',
    });
  });

  test('steps that branch, or follow another order, are not the chain the platform holds', () => {
    const branching = described(() =>
      new StateGraph(State)
        .addNode(...task('dev', 'dev'))
        .addNode(...task('qa', 'qa'))
        .addEdge(START, 'dev')
        .addEdge(START, 'qa'),
    );
    const reversed = described(() =>
      new StateGraph(State)
        .addNode(...task('qa', 'qa'))
        .addNode(...task('dev', 'dev'))
        .addEdge(START, 'qa')
        .addEdge('qa', 'dev'),
    );

    for (const workflow of [branching, reversed]) {
      expect(matchSteps(workflow, manifest, 'feature')).toMatchObject({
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

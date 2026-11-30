import { describe, expect, test } from 'bun:test';
import type { WorkflowDefinition } from './contract';
import { readWorkflowDefinition } from './definition';
import { describeWorkflow } from './description';

const run = () => Promise.resolve(null);

/** A change of work: plumbing first, then plan, build and a person's review. */
const change: WorkflowDefinition<unknown> = {
  name: 'change',
  description: 'Plan, build and review a change.',
  inputs: { change: { description: 'The change to make.' } },
  tasks: {
    review: {
      needs: ['build'],
      step: { code: 'review', title: 'Review' },
      agent: {
        performer: 'person',
        instructions: 'Review the change.',
        input: () => null,
        reply: { schema: { type: 'object' } },
      },
    },
    fetch: { run },
    build: { needs: ['prepare'], step: { code: 'build', title: 'Build' }, run },
    prepare: { needs: ['plan'], run },
    plan: { needs: ['fetch'], step: { code: 'plan', title: 'Plan' }, run },
  },
};

describe('a workflow described as data', () => {
  test('lists tasks after those they need, and steps after the nearest steps they need', () => {
    const described = describeWorkflow(change);

    expect(described.tasks.map((task) => task.id)).toEqual([
      'fetch',
      'plan',
      'prepare',
      'build',
      'review',
    ]);
    expect(described.steps).toEqual([
      { code: 'plan', title: 'Plan', task: 'plan', after: [] },
      { code: 'build', title: 'Build', task: 'build', after: ['plan'] },
      { code: 'review', title: 'Review', task: 'review', after: ['build'] },
    ]);
    expect(described.tasks.at(-1)).toEqual({
      id: 'review',
      kind: 'agent',
      performer: 'person',
      needs: ['build'],
      step: { code: 'review', title: 'Review' },
      instructionsSha256: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
      replySchema: { type: 'object' },
    });
  });

  test('has a digest that changes with an instruction and not with the order tasks are written in', () => {
    const { digest } = describeWorkflow(change);
    const reordered = {
      ...change,
      tasks: Object.fromEntries(Object.entries(change.tasks).reverse()),
    };
    const review = change.tasks['review'];
    if (review === undefined || !('agent' in review)) throw new Error('review is an agent task');
    const reworded = {
      ...change,
      tasks: {
        ...change.tasks,
        review: { ...review, agent: { ...review.agent, instructions: 'Look.' } },
      },
    };

    expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(describeWorkflow(reordered).digest).toBe(digest);
    expect(describeWorkflow(reworded).digest).not.toBe(digest);
  });
});

describe('the steps a step comes after', () => {
  test('are the nearest only: a need on an earlier step another need already follows is dropped', () => {
    const redundant: WorkflowDefinition<unknown> = {
      ...change,
      tasks: {
        a: { step: { code: 'dev', title: 'Dev' }, run },
        fetch: { needs: ['a'], run },
        b: { needs: ['fetch'], step: { code: 'qa', title: 'QA' }, run },
        c: { needs: ['a', 'b'], step: { code: 'ship', title: 'Ship' }, run },
      },
    };

    expect(describeWorkflow(redundant).steps.map(({ code, after }) => [code, after])).toEqual([
      ['dev', []],
      ['qa', ['dev']],
      ['ship', ['qa']],
    ]);
  });
});

describe('a workflow whose steps cannot be WBS steps is refused', () => {
  const withStep = (code: unknown, title: unknown = 'A step') => ({
    ...change,
    tasks: { only: { step: { code, title }, run } },
  });

  test('a step code the platform cannot hold, naming it', () => {
    for (const code of ['Build', '1st', 's1', 's2-dev', 'a b', 7, 'x'.repeat(33)]) {
      expect(readWorkflowDefinition(withStep(code))).toEqual({
        problem: expect.stringContaining(`task only has the step code ${String(code)}`) as string,
      });
    }
    expect(readWorkflowDefinition(withStep('s-dev'))).toHaveProperty('definition');
    expect(readWorkflowDefinition(withStep('x'.repeat(32)))).toHaveProperty('definition');
  });

  test('a step without a title, a performer that is not agent or person, and a step done twice', () => {
    const twice = {
      ...change,
      tasks: {
        one: { step: { code: 'dev', title: 'Dev' }, run },
        two: { step: { code: 'dev', title: 'Dev again' }, run },
      },
    };
    const robot = {
      ...change,
      tasks: {
        ask: {
          agent: {
            performer: 'robot',
            instructions: 'x',
            input: () => null,
            reply: { schema: {} },
          },
        },
      },
    };

    expect(readWorkflowDefinition(withStep('dev', ' '))).toEqual({
      problem: 'workflow change task only has a step without a title',
    });
    expect(readWorkflowDefinition(robot)).toEqual({
      problem: 'workflow change task ask has the performer "robot", not agent or person',
    });
    expect(readWorkflowDefinition(twice)).toEqual({
      problem: 'workflow change tasks one and two both do the step dev; a step is done by one task',
    });
  });
});

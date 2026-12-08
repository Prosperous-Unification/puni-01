import { describe, expect, test } from 'bun:test';
import type { PuniAgentProfile, PuniExecutionKey } from './agent-port';
import { sessionAttributesOf } from './graph-step';
import { sessionOf } from './round-guards';

const env = {
  actor: { kind: 'agent', id: 'a-1' },
  host: { id: 'h-1', platform: 'linux', labels: {} },
} as const;

describe("[p20] a round's session", () => {
  test('names the WBS project, package and item of a run with a subject', () => {
    const session = sessionAttributesOf(
      {
        runId: 'r-1',
        workflow: 'build',
        startedBy: { kind: 'person', id: 'p-1' },
        subject: {
          projectId: 'plan-1',
          projectRevision: 3,
          workPackageId: 'wp-1',
          workItemId: 'wi-1',
        },
      },
      env,
    );

    expect(session).toMatchObject({
      'puni.project.id': 'plan-1',
      'puni.project.revision': '3',
      'puni.work_package.id': 'wp-1',
      'puni.work_item.id': 'wi-1',
      'enduser.id': 'p-1',
      'puni.started_by.kind': 'person',
      'puni.actor.id': 'a-1',
    });
  });

  test('a run with no subject names no project, package or item', () => {
    const session = sessionAttributesOf(
      { runId: 'r-1', workflow: 'build', startedBy: { kind: 'person', id: 'p-1' } },
      env,
    );

    expect(Object.keys(session).filter((name) => /project|work_/u.test(name))).toEqual([]);
  });

  test("adds the profile's effort only when the profile names one", () => {
    const profile = {
      name: 'careful',
      agent: { strategy: 'cli', agent: 'claude' },
      model: { model: 'opus', effort: 'high' },
    } as unknown as PuniAgentProfile;
    const round = { task: 'write', executionKey: 'k-1' as PuniExecutionKey };

    expect(sessionOf({ session: {} }, profile, round)['puni.agent.effort']).toBe('high');
    expect(
      sessionOf({ session: {} }, { ...profile, model: { model: 'opus' } }, round),
    ).not.toHaveProperty('puni.agent.effort');
  });
});

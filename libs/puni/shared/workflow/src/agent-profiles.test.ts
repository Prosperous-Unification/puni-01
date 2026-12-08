import { describe, expect, test } from 'bun:test';
import { isProfileName, type PuniProfileName } from './agent-port';
import { labelsOfAgent, noProfiles, type PuniProfilesFile } from './agent-profiles';

function named(name: string): PuniProfileName {
  if (!isProfileName(name)) throw new Error(`${name} is no profile name`);
  return name;
}

describe('[p20] labelsOfAgent', () => {
  const file: PuniProfilesFile = {
    ...noProfiles,
    profiles: {
      deep: {
        agent: { strategy: 'cli', agent: 'codex' },
        model: { model: 'model-6', effort: 'high' },
      },
      quick: { agent: { strategy: 'cli', agent: 'claude' }, model: { model: 'model-5' } },
      odd: { agent: 'codex' },
    },
    hints: {},
  };
  const choose = (name: string) => ({ profile: named(name), byHint: {} });

  test('names the harness, model and effort of the profile a run chose', () => {
    expect(labelsOfAgent(choose('deep'), file)).toEqual({
      harness: 'codex',
      model: 'model-6',
      effort: 'high',
    });
  });

  test('a profile without an effort leaves none of another agent', () => {
    expect(labelsOfAgent(choose('quick'), file)).toEqual({
      harness: 'claude',
      model: 'model-5',
      effort: '',
    });
  });

  test('the profile the host maps drafting to wins over the profile of the run', () => {
    const hinted = { ...file, hints: { propose: named('deep') } };
    expect(labelsOfAgent(choose('quick'), hinted)['harness']).toBe('codex');
  });

  test('a run that chose none, and a profile that does not say, name nobody', () => {
    expect(labelsOfAgent(undefined, file)).toEqual({});
    expect(labelsOfAgent(choose('odd'), file)).toEqual({});
  });
});

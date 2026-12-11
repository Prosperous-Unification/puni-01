import { describe, expect, test } from 'bun:test';
import {
  isProfileHint,
  isProfileName,
  type PuniProfileHint,
  type PuniProfileName,
} from './agent-port';
import { labelsOfAgent, noProfiles, profileNameFor, type PuniProfilesFile } from './agent-profiles';

function named(name: string): PuniProfileName {
  if (!isProfileName(name)) throw new Error(`${name} is no profile name`);
  return name;
}

function hinted(hint: string): PuniProfileHint {
  if (!isProfileHint(hint)) throw new Error(`${hint} is no profile hint`);
  return hint;
}

describe('[p20] profileNameFor', () => {
  const choice = { profile: named('broad'), byHint: {} };

  test('a run with a profile and no mapping for prove is refused naming the hint', () => {
    const chosen = profileNameFor(choice, hinted('prove'), {});
    expect(chosen.value).toBeUndefined();
    expect(chosen.problem).toContain('prove');
  });

  test("prove takes the run's own mapping, then the host's", () => {
    const own = { ...choice, byHint: { prove: named('confined') } };
    expect(profileNameFor(own, hinted('prove'), { prove: named('host') })).toEqual({
      value: named('confined'),
    });
    expect(profileNameFor(choice, hinted('prove'), { prove: named('host') })).toEqual({
      value: named('host'),
    });
  });

  test("any other unmapped hint falls back to the run's profile, and a run with none names none", () => {
    expect(profileNameFor(choice, hinted('score'), {})).toEqual({ value: named('broad') });
    expect(profileNameFor(undefined, hinted('prove'), {})).toEqual({ value: undefined });
  });
});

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

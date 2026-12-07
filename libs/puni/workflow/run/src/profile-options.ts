import { message, multiple, option, optional, string } from '@optique/core';
import { refuseCall } from '@puni-monorepo/shared-service';
import {
  isProfileHint,
  isProfileName,
  type PuniProfileChoice,
  type PuniProfileName,
} from '@puni-monorepo/shared-workflow';

/** `--profile NAME` and `--profile-for HINT=NAME`, as `workflow run` and `workflow next` take them. */
export const profileOptions = {
  profile: optional(
    option('--profile', string({ metavar: 'NAME' }), {
      description: message`Perform the run's agent tasks with this profile of the host's.`,
    }),
  ),
  profileFor: multiple(
    option('--profile-for', string({ metavar: 'HINT=NAME' }), {
      description: message`Perform the tasks that give HINT with the profile NAME; repeat for each hint.`,
    }),
  ),
};

/**
 * The profile choice `--profile` and `--profile-for` give, or `undefined` when neither is given;
 * a hint without a profile, a malformed or repeated one is thrown as `PuniServiceCallRefused`.
 */
export function readProfileChoice(given: {
  readonly profile?: string | undefined;
  readonly profileFor?: readonly string[] | undefined;
}): PuniProfileChoice | undefined {
  const { profile, profileFor = [] } = given;
  if (profile === undefined) {
    if (profileFor.length > 0) return refuseCall('--profile-for is given with --profile only');
    return undefined;
  }
  if (!isProfileName(profile)) return refuseCall('--profile names no profile');
  const byHint: Record<string, PuniProfileName> = {};
  for (const pair of profileFor) {
    const at = pair.indexOf('=');
    const hint = pair.slice(0, at);
    const name = pair.slice(at + 1);
    if (at <= 0 || !isProfileHint(hint) || !isProfileName(name)) {
      return refuseCall(`--profile-for ${pair} is not HINT=NAME`);
    }
    if (Object.hasOwn(byHint, hint)) return refuseCall(`--profile-for ${hint} is given twice`);
    byHint[hint] = name;
  }
  return { profile, byHint };
}

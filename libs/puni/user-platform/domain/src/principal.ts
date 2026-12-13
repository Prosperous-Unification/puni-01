import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

/** Each principal kind with the `sub_profile` claim its tokens carry. */
const subProfiles = { user: 'user', ai_agent: 'ai_agent' } as const;

export type PuniPrincipalKind = keyof typeof subProfiles;
export type PuniSubProfile = (typeof subProfiles)[PuniPrincipalKind];

/** Kept for agents that act for no person, so no other meaning takes the name. */
const reservedKind = 'service';

function isPrincipalKind(name: string): name is PuniPrincipalKind {
  return Object.hasOwn(subProfiles, name);
}

export function principalKindOf(name: string): PuniValueOrProblem<PuniPrincipalKind> {
  if (isPrincipalKind(name)) return { value: name };
  if (name === reservedKind) return { problem: `the principal kind ${name} is reserved` };
  const known = Object.keys(subProfiles).join(', ');
  return { problem: `unknown principal kind ${JSON.stringify(name)}; known: ${known}` };
}

export function subProfileOf(kind: PuniPrincipalKind): PuniSubProfile {
  return subProfiles[kind];
}

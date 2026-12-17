import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';

/** `org:<id>`, then `/<type>:<id>` for each narrower part, as `org:A/mcp:demo/tool:read`. */
export type PuniTarget = string & { readonly puniTarget: true };

const targetPattern = /^org:[A-Za-z0-9][\w.-]*(?:\/(?!org:)[a-z][a-z0-9-]*:[A-Za-z0-9][\w.-]*)*$/u;

function isTarget(text: string): text is PuniTarget {
  return targetPattern.test(text);
}

export function targetOf(text: string): PuniValueOrProblem<PuniTarget> {
  if (isTarget(text)) return { value: text };
  return {
    problem: `${JSON.stringify(text)} is no target; write org:<id>, then /<type>:<id> for each narrower part`,
  };
}

export function organizationTargetOf(organization: string): PuniValueOrProblem<PuniTarget> {
  return targetOf(`org:${organization}`);
}

export function isTargetOfOrganization(target: PuniTarget, organization: string): boolean {
  return target.split('/', 1)[0] === `org:${organization}`;
}

/** The one organization that every target is under; none where they name none or several. */
export function organizationOfTargets(targets: readonly PuniTarget[]): string | undefined {
  const [only, ...more] = new Set(
    targets.map((target) => target.split('/', 1)[0]?.slice('org:'.length)),
  );
  return more.length === 0 ? only : undefined;
}

/** Compares whole parts, so `tool:read` does not cover `tool:read-all`. */
export function isTargetWithin(target: PuniTarget, container: PuniTarget): boolean {
  return target === container || target.startsWith(`${container}/`);
}

/** The targets that both lists cover: of each overlapping pair, the narrower. */
export function commonTargets(
  left: readonly PuniTarget[],
  right: readonly PuniTarget[],
): readonly PuniTarget[] {
  const common = [
    ...left.filter((target) => right.some((container) => isTargetWithin(target, container))),
    ...right.filter((target) => left.some((container) => isTargetWithin(target, container))),
  ];
  return [...new Set(common)];
}

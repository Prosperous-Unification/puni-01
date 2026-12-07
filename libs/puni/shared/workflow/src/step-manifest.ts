import type { PuniWorkflowDescription } from './contract';
import { refuseWorkflow } from './failures';

/** Each list is in the project's step order, which may interleave a type's own steps with every-type ones. */
export interface PuniWbsStepManifest {
  readonly version: 1;
  readonly project: { readonly id: string; readonly revision: number };
  readonly default: readonly string[];
  readonly types: readonly {
    readonly workItemTypeId: string;
    readonly codes: readonly string[];
  }[];
}

/** `isChainInStepOrder`: each step comes after exactly the one before it, the only step graph the platform holds. */
export interface PuniWbsStepMatch {
  readonly matches: boolean;
  readonly projectId: string;
  readonly projectRevision: number;
  readonly workItemTypeId?: string | undefined;
  readonly resolvedCodes: readonly string[];
  readonly missingCodes: readonly string[];
  readonly unknownCodes: readonly string[];
  readonly isChainInStepOrder: boolean;
}

function isStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isUnique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readType(
  value: unknown,
): { readonly type: PuniWbsStepManifest['types'][number] } | { readonly problem: string } {
  if (!isObject(value)) return { problem: 'has a type that is not an object' };
  const { workItemTypeId, codes } = value;
  if (typeof workItemTypeId !== 'string' || workItemTypeId === '') {
    return { problem: 'has a type without a work item type id' };
  }
  if (!isStrings(codes) || !isUnique(codes)) {
    return { problem: `has codes of the type ${workItemTypeId} that are not distinct strings` };
  }
  return { type: { workItemTypeId, codes } };
}

export function readStepManifest(
  value: unknown,
): { readonly manifest: PuniWbsStepManifest } | { readonly problem: string } {
  if (!isObject(value) || value['version'] !== 1) {
    return { problem: 'is not a version 1 step manifest' };
  }
  const { project, types } = value;
  const defaults = value['default'];
  if (
    !isObject(project) ||
    typeof project['id'] !== 'string' ||
    project['id'] === '' ||
    typeof project['revision'] !== 'number' ||
    !Number.isSafeInteger(project['revision']) ||
    project['revision'] < 0
  ) {
    return { problem: 'has no project id and whole revision from 0' };
  }
  if (!isStrings(defaults) || !isUnique(defaults)) {
    return { problem: 'has default codes that are not distinct strings' };
  }
  if (!Array.isArray(types)) return { problem: 'has no types' };
  const read: PuniWbsStepManifest['types'][number][] = [];
  for (const entry of types) {
    const checked = readType(entry);
    if ('problem' in checked) return checked;
    if (read.some((earlier) => earlier.workItemTypeId === checked.type.workItemTypeId)) {
      return { problem: `lists the type ${checked.type.workItemTypeId} twice` };
    }
    read.push(checked.type);
  }
  return {
    manifest: {
      version: 1,
      project: { id: project['id'], revision: project['revision'] },
      default: defaults,
      types: read,
    },
  };
}

function resolveCodes(manifest: PuniWbsStepManifest, workItemTypeId: string | undefined) {
  if (workItemTypeId === undefined) return manifest.default;
  const typed = manifest.types.find((type) => type.workItemTypeId === workItemTypeId);
  if (typed === undefined) {
    const known = manifest.types.map((type) => type.workItemTypeId).join(', ') || 'none';
    refuseWorkflow(
      `the step manifest of project ${manifest.project.id} has no work item type ${workItemTypeId}; its types: ${known}`,
    );
  }
  return typed.codes;
}

/** A type the manifest does not list is refused, as the platform refuses an unmapped type. */
export function matchSteps(
  description: PuniWorkflowDescription,
  manifest: PuniWbsStepManifest,
  workItemTypeId?: string,
): PuniWbsStepMatch {
  const resolvedCodes = resolveCodes(manifest, workItemTypeId);
  const done = description.steps.map((step) => step.code);
  const missingCodes = resolvedCodes.filter((code) => !done.includes(code));
  const unknownCodes = done.filter((code) => !resolvedCodes.includes(code));
  const byCode = new Map(description.steps.map((step) => [step.code, step.after]));
  const isChainInStepOrder = resolvedCodes.every((code, at) => {
    const after = byCode.get(code);
    const before = resolvedCodes[at - 1];
    return (
      after !== undefined &&
      after.length === (before === undefined ? 0 : 1) &&
      (before === undefined || after[0] === before)
    );
  });
  return {
    matches: missingCodes.length === 0 && unknownCodes.length === 0 && isChainInStepOrder,
    projectId: manifest.project.id,
    projectRevision: manifest.project.revision,
    ...(workItemTypeId === undefined ? {} : { workItemTypeId }),
    resolvedCodes,
    missingCodes,
    unknownCodes,
    isChainInStepOrder,
  };
}

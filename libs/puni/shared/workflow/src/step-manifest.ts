import type { WorkflowDescription } from './contract';

/**
 * The steps a project of the platform's WBS resolves, as it exports them at one revision: the
 * codes every work item gets, `default`, and the codes each work item type adds, each list in the
 * project's step order. A type's leaf resolves `default` and its type's codes; an untyped leaf
 * resolves `default` alone.
 */
export interface StepManifest {
  readonly version: 1;
  readonly project: { readonly id: string; readonly revision: number };
  readonly default: readonly string[];
  readonly types: readonly {
    readonly workItemTypeId: string;
    readonly codes: readonly string[];
  }[];
}

/**
 * How a workflow's steps match the steps a leaf resolves: `matches` when they are the same codes,
 * chained in the same order; the `resolvedCodes` in step order; the codes the leaf resolves that no
 * task does, `missingCodes`; the codes a task does that the leaf does not resolve, `unknownCodes`;
 * and `isChainInStepOrder`, whether each step comes after exactly the one before it in that order,
 * the only step graph the platform holds.
 */
export interface StepMatch {
  readonly matches: boolean;
  readonly projectId: string;
  readonly projectRevision: number;
  readonly workItemTypeId?: string | undefined;
  readonly resolvedCodes: readonly string[];
  readonly missingCodes: readonly string[];
  readonly unknownCodes: readonly string[];
  readonly isChainInStepOrder: boolean;
}

/** Whether `value` is an array of strings. */
function isStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/** Whether `value` is an object that is not an array. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The step manifest `value` holds, or what is wrong with it: not version 1, a project without an
 * id or a whole revision from 0, or code lists that are not strings.
 */
export function readStepManifest(
  value: unknown,
): { readonly manifest: StepManifest } | { readonly problem: string } {
  if (!isObject(value) || value['version'] !== 1)
    return { problem: 'is not a version 1 step manifest' };
  const { project, types } = value;
  if (
    !isObject(project) ||
    typeof project['id'] !== 'string' ||
    typeof project['revision'] !== 'number' ||
    !Number.isSafeInteger(project['revision']) ||
    project['revision'] < 0
  ) {
    return { problem: 'has no project id and whole revision from 0' };
  }
  if (!isStrings(value['default'])) return { problem: 'has default codes that are not strings' };
  if (!Array.isArray(types)) return { problem: 'has no types' };
  const read: StepManifest['types'][number][] = [];
  for (const type of types) {
    if (
      !isObject(type) ||
      typeof type['workItemTypeId'] !== 'string' ||
      !isStrings(type['codes'])
    ) {
      return { problem: 'has a type that is not a work item type id and its codes' };
    }
    read.push({ workItemTypeId: type['workItemTypeId'], codes: type['codes'] });
  }
  return {
    manifest: {
      version: 1,
      project: { id: project['id'], revision: project['revision'] },
      default: value['default'],
      types: read,
    },
  };
}

/**
 * How the steps of `description` match those a leaf of `workItemTypeId`, or an untyped leaf when
 * it is `undefined`, resolves in `manifest`, as {@link StepMatch} says. A type the manifest does
 * not list resolves `default` alone, as the platform resolves it.
 */
export function matchSteps(
  description: WorkflowDescription,
  manifest: StepManifest,
  workItemTypeId?: string,
): StepMatch {
  const typed =
    workItemTypeId === undefined
      ? []
      : (manifest.types.find((type) => type.workItemTypeId === workItemTypeId)?.codes ?? []);
  const resolvedCodes = [...new Set([...manifest.default, ...typed])];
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

import type { PuniGraphWorkflow } from './graph-description';
import { refuseWorkflow } from './failures';

/** The value `record` holds under `key` itself, never one it inherits, such as `constructor`. */
export function ownProperty<Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
): Value | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The longest step code the platform holds. */
const stepCodeMaxLength = 32;

/**
 * Whether `code` can be a platform step code: a lower-case letter, then lower-case letters,
 * digits or hyphens, at most {@link stepCodeMaxLength} in all, and not `s<digits>` or
 * `s<digits>-…`, which the platform keeps for ordinal references.
 */
export function isStepCode(code: string): boolean {
  return (
    code.length <= stepCodeMaxLength &&
    /^[a-z][a-z0-9-]*$/u.test(code) &&
    !/^s[0-9]+(-|$)/u.test(code)
  );
}

/** The inputs of a new run of `workflow`: every one it requires, and none it does not know. */
export function judgeInputs(
  workflow: Pick<PuniGraphWorkflow<unknown>, 'name' | 'inputs'>,
  inputs: Readonly<Record<string, string>>,
): void {
  const known = Object.keys(workflow.inputs);
  const unknown = Object.keys(inputs).filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    refuseWorkflow(
      `the workflow ${workflow.name} has no input ${unknown.join(', ')}; its inputs: ${known.join(', ') || 'none'}`,
    );
  }
  const missing = known.filter(
    (name) =>
      ownProperty(workflow.inputs, name)?.optional !== true &&
      ownProperty(inputs, name) === undefined,
  );
  if (missing.length > 0) {
    refuseWorkflow(`the workflow ${workflow.name} needs the input ${missing.join(', ')}`);
  }
}

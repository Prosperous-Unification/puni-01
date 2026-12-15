import { corj } from './corj';

/** The names of the fields that hold free text about a failure, wherever a sink stores or sends one. */
export const failureTextFields: readonly string[] = [
  'reason',
  'problem',
  'said',
  'stderr',
  'delivery',
  'failure',
  'note',
];

function isPlainObject(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** `visit` mapped over an array's entries or a plain object's fields but `report`; else `value`. */
function mapped(value: unknown, visit: (field: unknown, key?: string) => unknown): unknown {
  if (Array.isArray(value)) {
    const list: readonly unknown[] = value;
    return list.map((entry) => visit(entry));
  }
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]: [string, unknown]) => [
      key,
      key === 'report' ? field : visit(field, key),
    ]),
  );
}

/** Every string in `value`, a `report` left out, through {@link corj}'s `scrubText`. */
function scrubbedText(value: unknown): unknown {
  if (typeof value === 'string') return corj.scrubText(value);
  return mapped(value, scrubbedText);
}

function scrubbedUnder(value: unknown, keys: ReadonlySet<string>): unknown {
  return mapped(value, (field, key) =>
    key !== undefined && keys.has(key) ? scrubbedText(field) : scrubbedUnder(field, keys),
  );
}

/**
 * `value` as a sink (a repository that persists or sends it) writes it: every string under a field
 * named in `keys`, at any depth, through {@link corj}'s `scrubText`; a `report` stays as its maker
 * redacted it. Arrays and plain objects are copied; any other value is returned as is.
 */
export function scrubbedFields(
  value: Readonly<Record<string, unknown>>,
  keys?: readonly string[],
): Record<string, unknown>;
export function scrubbedFields(value: unknown, keys?: readonly string[]): unknown;
export function scrubbedFields(
  value: unknown,
  keys: readonly string[] = failureTextFields,
): unknown {
  return scrubbedUnder(value, new Set(keys));
}

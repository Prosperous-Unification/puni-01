import { describeValue, isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniTestVmSize } from './contract';

/**
 * A scenario's argument: `{{ vm }}` (the test VM's name), `{{ first_change_id }}` (the change id
 * of the apply that first converged it), `{{ controller_image }}`, `{{ NAME }}` or
 * `{{ NAME[N] }}` (a top-level value of the test vars, or an item of a list one), or plain text.
 */
export const scenarioArgumentPattern = /^\{\{ ([a-z_][a-z0-9_]*)(?:\[(\d+)\])? \}\}$/u;

/** A scenario's arguments, each `{{ NAME }}` filled; an unknown name fails loudly. */
export function scenarioArguments(
  args: readonly string[],
  values: {
    readonly vm: string;
    readonly firstChangeId: string;
    readonly image: string;
    readonly vars: Readonly<Record<string, unknown>>;
  },
): readonly string[] | { readonly problem: string } {
  const out: string[] = [];
  for (const arg of args) {
    const matched = scenarioArgumentPattern.exec(arg);
    if (matched === null) {
      out.push(arg);
      continue;
    }
    const [, name = '', index] = matched;
    const named: Readonly<Record<string, unknown>> = {
      ...values.vars,
      vm: values.vm,
      first_change_id: values.firstChangeId,
      controller_image: values.image,
    };
    const whole = named[name];
    const value =
      index === undefined || !Array.isArray(whole) ? whole : (whole[Number(index)] as unknown);
    if (typeof value !== 'string' || (index !== undefined && !Array.isArray(whole))) {
      return { problem: `${arg} names nothing the test has as text` };
    }
    out.push(value);
  }
  return out;
}

export const defaultTestVmSize: PuniTestVmSize = { memoryGiB: 3, processors: 2, diskGiB: 20 };

/** A case file's `vm`, each field a whole number above 0; `refuse` names the field at fault. */
export function readTestVmSize(value: unknown, refuse: (problem: string) => never): PuniTestVmSize {
  if (!isRecord(value)) return refuse(`vm is ${describeValue(value)}; expected a mapping`);
  const keys = ['memory_gib', 'processors', 'disk_gib'];
  const stray = Object.keys(value).find((key) => !keys.includes(key));
  if (stray !== undefined) refuse(`vm.${stray} is not a key; vm holds ${keys.join(', ')}`);
  const whole = (key: string): number => {
    const count = value[key];
    if (count === undefined) return refuse(`vm.${key} is missing`);
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
      return refuse(`vm.${key} is ${describeValue(count)}; expected a whole number above 0`);
    }
    return count;
  };
  return {
    memoryGiB: whole('memory_gib'),
    processors: whole('processors'),
    diskGiB: whole('disk_gib'),
  };
}

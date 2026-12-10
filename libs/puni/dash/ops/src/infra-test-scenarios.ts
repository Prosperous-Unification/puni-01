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

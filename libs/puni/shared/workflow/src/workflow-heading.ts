import type { PuniWorkflowInputDeclaration } from './contract';

export function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface PuniWorkflowHeading {
  readonly name: string;
  readonly description: string;
  readonly inputs: Readonly<Record<string, PuniWorkflowInputDeclaration>>;
  /** Raised when what puni cannot read changes, such as a route's or a judge's code, so a run started before is refused rather than misled. */
  readonly revision?: number | undefined;
}

/** Reads values only, so it judges a module's source read without running it as well as the module loaded. */
export function readWorkflowHeading(
  value: unknown,
): { readonly heading: PuniWorkflowHeading } | { readonly problem: string } {
  if (!isObject(value)) return { problem: 'exports no workflow by default' };
  const { name, description, inputs, build, revision } = value;
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(name)) {
    return { problem: 'has no name of lower-case words joined by hyphens' };
  }
  if (typeof description !== 'string') return { problem: `workflow ${name} has no description` };
  const described = (input: unknown) => isObject(input) && typeof input['description'] === 'string';
  if (!isObject(inputs) || !Object.values(inputs).every(described)) {
    return { problem: `workflow ${name} has inputs without a description each` };
  }
  if (typeof build !== 'function') return { problem: `workflow ${name} has no build function` };
  if (revision !== undefined && !(typeof revision === 'number' && Number.isInteger(revision))) {
    return { problem: `workflow ${name} has a revision that is not a whole number` };
  }
  return {
    heading: {
      name,
      description,
      ...(revision === undefined ? {} : { revision }),
      inputs: Object.fromEntries(
        Object.entries(inputs).flatMap(([input, declared]) =>
          isObject(declared) && typeof declared['description'] === 'string'
            ? [
                [
                  input,
                  { description: declared['description'], optional: declared['optional'] === true },
                ],
              ]
            : [],
        ),
      ),
    },
  };
}

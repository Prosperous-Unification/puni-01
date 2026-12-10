import { describeCause } from '@puni-monorepo/shared-failures';
import { describeValue, isRecord } from '@puni-monorepo/shared-checkout';
import { PuniCaseFileInvalid } from './failures';
import type { PuniNodeType } from './nodes';

/** Where a type's test vars live, under `infra/ansible`: the vars `puni dash ops vm test` applies. */
export function testVarsPath(type: PuniNodeType): string {
  return `tests/${type}/test-vars.json`;
}

/** The values `${puni:NAME}` may name, which `PuniTestVmsResource.fixtures` makes for one VM. */
export const testVarsFixtures = [
  'vm_key',
  'jump_key',
  'ssh_source',
  'vm_address',
  'wg_private_key',
  'wg_public_key',
  'tls_ca',
  'tls_server_cert',
  'tls_server_key',
  'tls_client_cert',
  'tls_client_key',
] as const;

export type PuniTestVarsFixtures = Readonly<Record<(typeof testVarsFixtures)[number], string>>;

const placeholder = /\$\{puni:([^}]*)\}/gu;

/**
 * A type's test vars with each `${puni:NAME}` in a text filled from `values`, the fixtures made
 * for one test VM; a name with no value, or a file that is not a JSON object, fails loudly.
 */
export function filledTestVars(
  file: string,
  text: string,
  values: Readonly<Record<string, string>>,
): Readonly<Record<string, unknown>> {
  const refuse = (problem: string): never => {
    throw new PuniCaseFileInvalid({ details: { file, problem } });
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return refuse(`is not JSON (${describeCause(cause)})`);
  }
  if (!isRecord(parsed)) return refuse(`holds ${describeValue(parsed)}, not a JSON object`);
  const fill = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return value.replaceAll(placeholder, (_, name: string) => {
        const filled = values[name];
        return (
          filled ??
          refuse(
            `names \${puni:${name}}, which puni does not make; it makes ${Object.keys(values).join(', ')}`,
          )
        );
      });
    }
    if (Array.isArray(value)) return value.map(fill);
    if (isRecord(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry)]));
    }
    return value;
  };
  return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, fill(value)]));
}

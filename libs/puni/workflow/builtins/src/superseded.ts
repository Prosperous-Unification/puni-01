import { nameRecord, type RecordRef } from '@puni-monorepo/shared-records';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
import type { FiledIn } from './closing';

/** The kinds of record a planning run files. */
type PlanningKind = 'inspection' | 'intent' | 'plan';

/** The part of the `puni.*` SDK that lists current records. */
export interface CurrentSdk {
  readonly burokrat: {
    readonly record: {
      readonly current: (
        call: ServiceCall<{
          readonly repository: FiledIn;
          readonly run: string;
          readonly kind: PlanningKind;
        }>,
      ) => Promise<{ readonly output: readonly { readonly ref: RecordRef }[] }>;
    };
  };
}

/** The current records of `kind` on the records remote. */
export async function currentRecords(
  puni: CurrentSdk,
  input: { readonly repository: FiledIn; readonly run: string; readonly kind: PlanningKind },
  env: Env,
): Promise<readonly RecordRef[]> {
  const { output } = await puni.burokrat.record.current({ input, env });
  return output.map(({ ref }) => ref);
}

/**
 * The current records of `input.kind` that `supersedes`, paths separated by commas, names. A path
 * named twice, or that of no such record, is refused.
 */
export async function findSuperseded(
  puni: CurrentSdk,
  supersedes: string | undefined,
  input: Parameters<typeof currentRecords>[1],
  env: Env,
): Promise<readonly RecordRef[]> {
  const named = (supersedes ?? '').split(',').map((path) => nameRecord(path.trim()));
  const paths = named.filter((path) => path !== '');
  if (paths.length === 0) return [];
  if (new Set(paths).size !== paths.length) throw new Error('the input supersedes repeats a path');
  const current = await currentRecords(puni, input, env);
  return paths.map((path) => {
    const found = current.find((ref) => ref.path === path);
    if (found === undefined) {
      throw new Error(`the input supersedes names ${path}, which is no current ${input.kind}`);
    }
    return found;
  });
}

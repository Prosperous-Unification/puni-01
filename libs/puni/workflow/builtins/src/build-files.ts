import { type } from 'arktype';
import { PuniPlanUnbuildable } from './failures';

/** The files a build keeps outside the checkout, as the build host reads and writes them. */
export interface PuniBuildFiles {
  readText(path: string): string | undefined;
  writeText(path: string, text: string): void;
}

/** `fallback` when the file is absent; throws naming the file when it does not meet `schema`. */
export function readJson<Schema extends type.Any>(
  text: string | undefined,
  path: string,
  schema: Schema,
  fallback: Schema['infer'],
): Schema['infer'] {
  if (text === undefined) return fallback;
  const read: unknown = schema(JSON.parse(text));
  if (read instanceof type.errors)
    throw new PuniPlanUnbuildable({
      details: { reason: `${path} is not what a build keeps: ${read.summary}` },
    });
  return read;
}

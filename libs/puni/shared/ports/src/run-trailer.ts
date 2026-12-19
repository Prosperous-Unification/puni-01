import { PuniRunTrailerRefused } from './failures';

/**
 * The Git trailer a workflow's records publication ends its commit message with, naming the run
 * that made it. The delivery tracker reads it back, and trusts it only where a filed record holds
 * the run it names.
 */
const puniRunTrailer = 'Puni-Run';

/** A run id is one token: what would break the trailer line is refused, not escaped. */
const runIdToken = /^\S+$/u;

/**
 * `message` with a `Puni-Run: <run>` trailer paragraph after it.
 * @throws PuniRunTrailerRefused when `run` is no single token a trailer can hold.
 */
export function withRunTrailer(message: string, run: string): string {
  if (!runIdToken.test(run)) throw new PuniRunTrailerRefused({ details: { run } });
  return `${message.trimEnd()}\n\n${puniRunTrailer}: ${run}`;
}

const trailerLine = new RegExp(`^${puniRunTrailer}: (\\S+)\\s*$`, 'u');

/** The runs the last paragraph of `message` names in `Puni-Run` trailers, in order, each once. */
export function readRunTrailers(message: string): readonly string[] {
  const paragraphs = message.trimEnd().split(/\n\s*\n/u);
  const last = paragraphs.length > 1 ? (paragraphs.at(-1) ?? '') : '';
  const runs = last.split('\n').flatMap((line) => {
    const [, run] = trailerLine.exec(line) ?? [];
    return run === undefined ? [] : [run];
  });
  return [...new Set(runs)];
}

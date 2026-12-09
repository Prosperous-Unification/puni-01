import { CorjMaker } from 'caught-object-report-json';
import { failureRedaction } from './redaction';

/**
 * The one configured caught-object-report-json maker. Every report of a caught value, here or in
 * any library, is made by it or from its options, so limits and redaction cannot drift.
 *
 * - `inspection: 'no-invoke'`: a report never runs a getter, `toString` or `toJSON` of the value.
 * - `maxDepth: 8`: corj follows `cause` and `errors` itself, so the depth reaches a root cause
 *   under two close-failure joins (each a failure and its AggregateError, two levels) over a
 *   cause chain of four.
 * - `maxChildren: 32`: more nodes with stacks than fit in `maxReportSize`, so the size bound
 *   decides what is cut, while the count still bounds the work on a wide AggregateError.
 * - `maxReportSize`: 16 KiB of compact JSON, in UTF-8 bytes.
 * - `redact`: {@link failureRedaction}.
 */
export const corj = new CorjMaker({
  inspection: 'no-invoke',
  maxDepth: 8,
  maxChildren: 32,
  maxReportSize: 16_384,
  reportSizeUnit: 'utf8-bytes',
  redact: failureRedaction,
});

/** Under corj's input limit of a million characters, with room for what a pattern replaces. */
const chunkLength = 262_144;

// A line ending in a credential's key and its `=` or `:` has its value on the next line, which a
// pattern's `\s*` reaches only when both are scrubbed together.
const danglingKey = /(?:[=:]|bearer)\s*$/iu;

/**
 * {@link corj}'s `scrubText` over text of any length, such as a play's whole output: corj
 * withholds a text over its input limit whole, as its replacement, and warns on stderr. The text
 * is scrubbed in chunks of whole lines (a longer line is withheld), a line ending in a key's `=` or `:`
 * kept with the next (up to three chunks' length), so a credential split over two lines is
 * scrubbed as one.
 */
export const longTextCorj = {
  scrubText(text: string): string {
    if (text.length <= chunkLength) return corj.scrubText(text);
    // A cut could split a credential into parts no pattern knows, so a longer line is withheld.
    const lines = text
      .split(/(?<=\n)/u)
      .map((line) =>
        line.length > chunkLength
          ? `[a line of ${String(line.trimEnd().length)} characters, withheld]${line.endsWith('\n') ? '\n' : ''}`
          : line,
      );
    const chunks: string[] = [];
    let chunk = '';
    for (const line of lines) {
      const over = chunk.length + line.length;
      if (over > 3 * chunkLength || (over > chunkLength && !danglingKey.test(chunk))) {
        chunks.push(chunk);
        chunk = '';
      }
      chunk += line;
    }
    chunks.push(chunk);
    return chunks.map((part) => corj.scrubText(part)).join('');
  },
};

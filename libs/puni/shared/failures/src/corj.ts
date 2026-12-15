import { CorjMaker } from 'caught-object-report-json';
import { failureRedaction } from './redaction';

/**
 * The one caught-object-report-json maker: every caught-value report is from it or its options, so
 * limits and redaction cannot drift. `no-invoke`: no getter, `toString` or `toJSON` runs. corj
 * follows `cause` and `errors`, so depth 8 reaches a root cause under two close-failure joins
 * (failure + AggregateError each) over a four-cause chain. 32 stacked children overflow
 * `maxReportSize` (compact JSON): size decides cuts, the count bounds wide AggregateErrors' work.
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
 * {@link corj}'s `scrubText` for text of any length, like a play's output (corj withholds text over
 * its limit whole, warning on stderr): by whole-line chunks, longer lines withheld, a line ending
 * in a key's `=` or `:` kept with the next (to three chunks), so split credentials scrub as one.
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

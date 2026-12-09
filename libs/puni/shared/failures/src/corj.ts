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

import { describeCause, errorNameOf } from './cause';
import { corj } from './corj';
import { type PuniFailureReport, reportFailure } from './report-failure';

/**
 * The attributes of a span's OpenTelemetry `exception` event: the failure's name, its redacted
 * one-line reason, and `exception.corj`, the JSON of its full redacted corj report, which the
 * maker bounds to its `maxReportSize`.
 */
export interface PuniSpanException {
  readonly 'exception.type': string;
  readonly 'exception.message': string;
  readonly 'exception.corj': string;
}

/** The name a report's first stack line starts with, else its constructor's, else its type. */
function typeOfReport(report: PuniFailureReport): string {
  const { stack } = report;
  const first = Array.isArray(stack) ? stack[0] : stack?.split('\n')[0];
  const named = first === undefined ? undefined : /^(?<name>[^\s:]+)(?::|$)/u.exec(first);
  const name = named?.groups?.['name'];
  if (name !== undefined) return name;
  if (typeof report.constructor_name === 'string') return report.constructor_name;
  return report.typeof ?? 'object';
}

/** The event of a failure already reported, such as a failed attempt's, with its redacted reason. */
export function spanExceptionOfReport(
  report: PuniFailureReport,
  message: string,
): PuniSpanException {
  return {
    'exception.type': typeOfReport(report),
    'exception.message': corj.scrubText(message),
    'exception.corj': JSON.stringify(report),
  };
}

/** The event of a caught value; a report that could not be made is the maker's own of it. */
export function spanExceptionOf(caught: unknown): PuniSpanException {
  const reporting = reportFailure(caught);
  return {
    'exception.type': errorNameOf(caught) ?? typeof caught,
    'exception.message': describeCause(caught),
    'exception.corj': JSON.stringify(
      reporting.reported ? reporting.reports.diagnostic : corj.makeReport(caught),
    ),
  };
}

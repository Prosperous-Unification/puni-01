import { percentText } from '@puni-monorepo/shared-points';
import type { PuniReviewScale } from './review-record';
import { PuniReviewRecordInvalid } from './failures';

/** The one form a review's Markdown writes a score in at `scale`, which {@link scoreOf} reads back. */
export function scoreText(value: number, scale: PuniReviewScale): string {
  return scale === 'percent' ? percentText(value) : String(value);
}

// A finding as its Markdown block gives it, its scores still the text they are written as.
interface PuniReadFinding {
  readonly finding: {
    readonly id: string;
    readonly title: string;
    readonly criteria: readonly string[];
    readonly evidence: readonly string[];
    readonly improvement: string;
  };
  readonly impact: string;
  readonly confidence: string | undefined;
  readonly rationale: string;
}

// A record's scale is what its structure says, never a guess from one score: percentages when it
// carries the Bug proofs line or any score written with `%`, tenths only for a record filed before.
export function scaleOf(read: readonly PuniReadFinding[], proving: boolean): PuniReviewScale {
  const scores = read.flatMap(({ impact, confidence }) => [impact, confidence ?? '']);
  return proving || scores.some((score) => score.endsWith('%')) ? 'percent' : 'tenths';
}

// Each score in the one form scoreText writes at `scale`, or refused naming that form.
function scoreOf(text: string, scale: PuniReviewScale, id: string, field: string): number {
  const refuse = (form: string): never => {
    throw new PuniReviewRecordInvalid({
      details: { reason: `the ${field} of ${id}, \`${text}\`, ${form}` },
    });
  };
  // Bare as String writes a number, an exponent included: a tiny tenths confidence is `1e-7`.
  const bare = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/u.test(text);
  if (scale === 'percent') {
    if (/^\d+%$/u.test(text)) return Number(text.slice(0, -1));
    const percent = bare
      ? `${String(Math.round(Number(text)))}%`
      : 'a whole percentage such as `80%`';
    return refuse(`must be written as the review template writes it: ${percent}`);
  }
  if (!bare) return refuse('must be a number, as every score of a record filed in tenths is');
  const value = Number(text);
  const top = field === 'impact' ? 10 : 1;
  if (value > top && value <= 100 && Number.isInteger(value)) {
    return refuse(
      `reads as tenths, at most ${String(top)}, since no score of the record has %; a percentage is written \`${text}%\``,
    );
  }
  return value;
}

export function scoredFinding(read: PuniReadFinding, scale: PuniReviewScale) {
  const { finding, impact, confidence, rationale } = read;
  return {
    ...finding,
    impact: scoreOf(impact, scale, finding.id, 'impact'),
    ...(confidence === undefined
      ? {}
      : { confidence: scoreOf(confidence, scale, finding.id, 'confidence') }),
    rationale,
  };
}

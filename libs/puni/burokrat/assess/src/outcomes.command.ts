import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, message, multiple, object, option, optional, string } from '@optique/core';
import type {
  PuniAssessCommandBindings,
  PuniDeliveries,
  PuniDeliveryLink,
  PuniOutcomeBreakdown,
} from './contract';

export const assessOutcomesParser = object({
  kind: constant('burokrat assess outcomes'),
  since: option('--since', string({ metavar: 'INSTANT' }), {
    description: message`The start of the period, included, in UTC, such as 2026-11-22T00:00:00Z.`,
  }),
  until: option('--until', string({ metavar: 'INSTANT' }), {
    description: message`The end of the period, excluded, in UTC.`,
  }),
  rateCard: optional(
    option('--rate-card', string({ metavar: 'PATH' }), {
      description: message`The rate card to price with (default: the shipped list prices).`,
    }),
  ),
  claudeProjects: multiple(
    option('--claude-projects', string({ metavar: 'DIR' }), {
      description: message`A Claude Code projects directory; repeatable (default: ~/.claude/projects).`,
    }),
  ),
  codexSessions: multiple(
    option('--codex-sessions', string({ metavar: 'DIR' }), {
      description: message`A Codex sessions directory; repeatable (default: ~/.codex/sessions).`,
    }),
  ),
  json: option('--json', {
    description: message`Print the whole breakdown as JSON instead of the summary.`,
  }),
});

function formatMoney(micros: number | null, currency: string): string {
  return micros === null ? 'n/a' : `${(micros / 1_000_000).toFixed(2)} ${currency}`;
}

function describeLink(link: PuniDeliveryLink): string {
  if (link.kind === 'linked') return `linked to ${link.workflow} run ${link.run}`;
  if (link.reason === 'leaf-without-report') {
    return `unlinked, no filed report names leaf ${link.leaf.number} of build ${link.leaf.key}`;
  }
  if (link.reason === 'ambiguous') {
    return `unlinked, ambiguous between runs ${link.runs.join(', ')}`;
  }
  return 'unlinked, no filed report or record names its run';
}

/** Shown in place of a full hash, as long as git shows one by default in a large repository. */
const shownHashLength = 12;

function formatDeliveries({ counts, rows }: PuniDeliveries): readonly string[] {
  const total = (count: 'delivered' | 'linked' | 'unlinked') =>
    String(counts.reduce((sum, repository) => sum + repository[count], 0));
  return [
    `deliveries: ${total('delivered')}, ${total('linked')} linked, ${total('unlinked')} unlinked`,
    ...counts.flatMap(({ repository, tip, delivered, linked, unlinked, workflows }) => [
      `  ${repository} origin/main at ${tip}: ${String(delivered)} delivered, ${String(linked)} linked, ${String(unlinked)} unlinked`,
      ...Object.entries(workflows).map(([workflow, runs]) => `    ${workflow}: ${String(runs)}`),
    ]),
    ...rows.map(
      ({ repository, commit, link }) =>
        `  ${repository} ${commit.slice(0, shownHashLength)} ${describeLink(link)}`,
    ),
  ];
}

function formatSummary(breakdown: PuniOutcomeBreakdown): string {
  const { currency } = breakdown;
  const money = (micros: number | null) => formatMoney(micros, currency);
  const coverage =
    breakdown.coverage === null ? 'n/a' : `${(breakdown.coverage * 100).toFixed(1)}%`;
  const remainder = Object.entries(breakdown.remainderMicros);
  const unpricedRows = breakdown.unpriced.reduce((sum, group) => sum + group.rows, 0);
  const lines = [
    `${breakdown.repository} from ${breakdown.period.since} to ${breakdown.period.until}`,
    `accepted outcomes: ${String(breakdown.acceptedOutcomes)}`,
    `cost: ${money(breakdown.pricedMicros)} API-equivalent at the ${breakdown.rateCard} rate card, ${String(breakdown.rows)} usage rows`,
    `per outcome: ${money(breakdown.microsPerOutcome)}`,
    `attributed: ${money(breakdown.attributedMicros)}, coverage ${coverage}`,
    `remainder: ${money(breakdown.pricedMicros - breakdown.attributedMicros)}`,
    ...remainder.map(([reason, micros]) => `  ${reason}: ${money(micros)}`),
    `unpriced: ${String(unpricedRows)} rows`,
    ...breakdown.unpriced.map(
      ({ harness, model, reason, rows }) =>
        `  ${harness} ${model}: ${String(rows)} rows, ${reason}`,
    ),
    `unreadable lines skipped: ${String(breakdown.unreadableLines.length)}`,
    ...formatDeliveries(breakdown.deliveries),
  ];
  return `${lines.join('\n')}\n`;
}

export const assessOutcomesCommandBinding: PuniAssessCommandBindings['burokrat assess outcomes'] = {
  input: ({ since, until, rateCard, claudeProjects, codexSessions }) => ({
    since,
    until,
    rateCard,
    claudeProjects,
    codexSessions,
  }),
  print(breakdown, io, request) {
    io.stdout(request.json ? `${JSON.stringify(breakdown, null, 2)}\n` : formatSummary(breakdown));
    return puniExitCodes.done.code;
  },
};

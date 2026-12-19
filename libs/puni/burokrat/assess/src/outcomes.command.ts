import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, map, message, multiple, object, option, optional, string } from '@optique/core';
import type {
  PuniAssessCommandBindings,
  PuniDeliveries,
  PuniDeliveryLink,
  PuniOutcomeBreakdown,
  PuniRunStartSource,
} from './contract';

/** A request names its run stores only when `--run-store` is given; none read as none given. */
export const assessOutcomesParser = map(
  object({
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
    runStores: optional(
      multiple(
        option('--run-store', string({ metavar: 'FILE' }), {
          description: message`A run store, the --state file of puni workflow run, whose runs count as started; repeatable (default: none).`,
        }),
        { min: 1 },
      ),
    ),
    json: option('--json', {
      description: message`Print the whole breakdown as JSON instead of the summary.`,
    }),
  }),
  ({ runStores, ...request }) => (runStores === undefined ? request : { ...request, runStores }),
);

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
  if (link.reason === 'trailer-run-unfiled') {
    return `unlinked, its Puni-Run trailer names runs no filed record holds: ${link.runs.join(', ')}`;
  }
  return 'unlinked, no filed report or record names its run';
}

/** Shown in place of a full hash, as long as git shows one by default in a large repository. */
const shownHashLength = 12;

function describeSource(source: PuniRunStartSource): string {
  if (source.kind === 'run-store') return `run store ${source.path}`;
  if (source.kind === 'record-run-link') return `run link of ${source.record}`;
  return `Puni-Run-Started of leaf ${source.leaf} in ${source.record}`;
}

const formatWorkflows = (workflows: Readonly<Record<string, number>>) =>
  Object.entries(workflows).map(([workflow, runs]) => `  ${workflow}: ${String(runs)}`);

function formatTracking({
  hookFirings,
  runsStarted,
  runsDelivered,
  leafOutcomes,
}: PuniDeliveries): readonly string[] {
  const { merged, refusedAttempts, stoppedLeaves, indeterminateRefusals, absentJournals } =
    leafOutcomes;
  const stores = runsStarted.stores.length === 0 ? 'none given' : runsStarted.stores.join(', ');
  return [
    'hook firings:',
    ...hookFirings.flatMap((firing) =>
      firing.kind === 'not-observed'
        ? [`  ${firing.harness}: not observed`]
        : firing.roots.map(
            ({ root, firings }) => `  ${firing.harness} ${root}: ${String(firings)}`,
          ),
    ),
    `runs started: ${String(runsStarted.runs.length)}, run stores: ${stores}`,
    ...formatWorkflows(runsStarted.workflows),
    ...runsStarted.runs.map(
      ({ run, workflow, startedAt, sources }) =>
        `  ${workflow} run ${run} started ${startedAt}, from ${sources.map(describeSource).join('; ')}`,
    ),
    `runs conflicting: ${String(runsStarted.conflicting.length)}, in no count above`,
    ...runsStarted.conflicting.map(
      ({ run, claims }) =>
        `  run ${run}: ${claims.map(({ source, workflow, startedAt }) => `${describeSource(source)} says ${workflow} started ${startedAt}`).join('; ')}`,
    ),
    `runs delivered: ${String(runsDelivered.runs.length)}`,
    ...formatWorkflows(runsDelivered.workflows),
    `merged leaves: ${String(merged.count)}, from ${merged.source}`,
    `refused attempts: ${String(refusedAttempts.count)}, from ${refusedAttempts.source}`,
    `stopped leaves: ${String(stoppedLeaves.count)}, from ${stoppedLeaves.source}`,
    `leaves whose refusals the journal cannot count: ${indeterminateRefusals.length === 0 ? 'none' : indeterminateRefusals.map(({ run, leaf }) => `${run} leaf ${leaf}`).join(', ')}`,
    `builds without a readable journal: ${absentJournals.length === 0 ? 'none' : absentJournals.join(', ')}`,
  ];
}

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
    ...formatTracking(breakdown.deliveries),
  ];
  return `${lines.join('\n')}\n`;
}

export const assessOutcomesCommandBinding: PuniAssessCommandBindings['burokrat assess outcomes'] = {
  input: ({ since, until, rateCard, claudeProjects, codexSessions, runStores }) => ({
    since,
    until,
    rateCard,
    claudeProjects,
    codexSessions,
    runStores: runStores ?? [],
  }),
  print(breakdown, io, request) {
    io.stdout(request.json ? `${JSON.stringify(breakdown, null, 2)}\n` : formatSummary(breakdown));
    return puniExitCodes.done.code;
  },
};

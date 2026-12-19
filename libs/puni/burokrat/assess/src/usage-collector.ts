import { describeValue, isRecord } from '@puni-monorepo/shared-checkout';
import type {
  PuniAgentHarness,
  PuniHarnessUsage,
  PuniHarnessLogLocation,
  PuniHookFiring,
  PuniSessionReferences,
  PuniUsagePeriod,
  PuniUsageRow,
  PuniUsageTokens,
} from './contract';
import { PuniHarnessLogInvalid } from './failures';
import { isInPeriod, readInstant } from './period';
import { isNoUsage } from './usage-tokens';
import { isSyntaxError } from '@puni-monorepo/shared-failures';

interface PuniCodexRolloutReader {
  readLine(raw: string, at: PuniHarnessLogLocation): void;
  finish(): void;
}

export interface PuniUsageCollector {
  readClaudeLine(raw: string, at: PuniHarnessLogLocation): void;
  startCodexRollout(): PuniCodexRolloutReader;
  collect(): PuniHarnessUsage;
}

type Fields = Readonly<Record<string, unknown>>;

function malformed(at: PuniHarnessLogLocation, problem: string): never {
  throw new PuniHarnessLogInvalid({ details: { ...at, problem } });
}

function readFields(value: unknown, where: string, at: PuniHarnessLogLocation): Fields {
  if (isRecord(value)) return value;
  return malformed(at, `has ${where} ${describeValue(value)}; expected an object`);
}

function readName(fields: Fields, key: string, where: string, at: PuniHarnessLogLocation): string {
  const value = fields[key];
  if (typeof value === 'string' && value !== '') return value;
  return malformed(at, `has ${where}${key} ${describeValue(value)}; expected a non-empty string`);
}

function readCount(fields: Fields, key: string, where: string, at: PuniHarnessLogLocation): number {
  const value = fields[key];
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  return malformed(at, `has ${where}${key} ${describeValue(value)}; expected a count`);
}

function readOptionalCount(
  fields: Fields,
  key: string,
  where: string,
  at: PuniHarnessLogLocation,
): number {
  return fields[key] === undefined ? 0 : readCount(fields, key, where, at);
}

function readBranch(value: unknown, where: string, at: PuniHarnessLogLocation): string | null {
  if (value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  return malformed(at, `has ${where} ${describeValue(value)}; expected a branch name`);
}

function readTimestamp(
  fields: Fields,
  at: PuniHarnessLogLocation,
): { spelled: string; instant: number } {
  const spelled = readName(fields, 'timestamp', '', at);
  const instant = readInstant(spelled);
  if (Number.isNaN(instant))
    malformed(at, `has timestamp ${JSON.stringify(spelled)}; expected an instant`);
  return { spelled, instant };
}

/** Where `cache_creation` splits cache writes, its hour-long part is the extended write. */
function readClaudeTokens(usage: Fields, at: PuniHarnessLogLocation): PuniUsageTokens {
  const where = 'message.usage.';
  const split =
    usage['cache_creation'] === undefined
      ? undefined
      : readFields(usage['cache_creation'], `${where}cache_creation`, at);
  const written = readOptionalCount(usage, 'cache_creation_input_tokens', where, at);
  const extended =
    split === undefined ? 0 : readOptionalCount(split, 'ephemeral_1h_input_tokens', where, at);
  const short =
    split?.['ephemeral_5m_input_tokens'] === undefined
      ? Math.max(written - extended, 0)
      : readCount(split, 'ephemeral_5m_input_tokens', where, at);
  return {
    input: readCount(usage, 'input_tokens', where, at),
    cacheWrite: short,
    cacheWriteExtended: extended,
    cacheRead: readOptionalCount(usage, 'cache_read_input_tokens', where, at),
    output: readCount(usage, 'output_tokens', where, at),
  };
}

/** Output is left out: it only grows across the lines of one request. */
function sameInput(left: PuniUsageTokens, right: PuniUsageTokens): boolean {
  return (
    left.input === right.input &&
    left.cacheWrite === right.cacheWrite &&
    left.cacheWriteExtended === right.cacheWriteExtended &&
    left.cacheRead === right.cacheRead
  );
}

interface CodexTotals {
  readonly input: number;
  readonly cached: number;
  readonly written: number;
  readonly output: number;
  readonly total: number;
}

function readCodexTotals(info: Fields, at: PuniHarnessLogLocation): CodexTotals {
  const where = 'payload.info.total_token_usage.';
  const totals = readFields(info['total_token_usage'], where.slice(0, -1), at);
  return {
    input: readCount(totals, 'input_tokens', where, at),
    cached: readCount(totals, 'cached_input_tokens', where, at),
    written: readCount(totals, 'cache_write_input_tokens', where, at),
    output: readCount(totals, 'output_tokens', where, at),
    total: readCount(totals, 'total_tokens', where, at),
  };
}

/**
 * How each directive PUNI's route hook prints begins: `routeDirective` of the skills library, whether
 * or not its skill is installed, and `missingStateDirective`, which names the records checkout no
 * system-state checkout beside it registers.
 */
const routeDirectiveOpenings: readonly RegExp[] = [
  /^PUNI routes every request in this repository through its workflows/u,
  /^PUNI routes every request in .+ through its workflows, but no system-state checkout beside it registers it\./u,
];

/** The root a session line names no working directory for. */
const unknownRoot = '(unknown)';

/** Whether `content`, a string or a list of texts, carries a route directive of either form. */
function carriesRouteDirective(content: unknown): boolean {
  if (typeof content === 'string')
    return routeDirectiveOpenings.some((opening) => opening.test(content));
  if (!Array.isArray(content)) return false;
  return content.some(
    (part: unknown) =>
      carriesRouteDirective(part) || (isRecord(part) && carriesRouteDirective(part['text'])),
  );
}

/** A Claude Code hook attachment whose added context is the route directive. */
function isClaudeRouteHook(entry: Fields): boolean {
  const attachment = entry['attachment'];
  if (entry['type'] !== 'attachment' || !isRecord(attachment)) return false;
  if (typeof attachment['hookEvent'] !== 'string' && typeof attachment['hookName'] !== 'string') {
    return false;
  }
  return ['content', 'stdout', 'additionalContext'].some((key) =>
    carriesRouteDirective(attachment[key]),
  );
}

/** A Codex developer message the hook's output became, carrying the route directive. */
function isCodexRouteHook(entry: Fields): boolean {
  const payload = entry['payload'];
  return (
    entry['type'] === 'response_item' &&
    isRecord(payload) &&
    payload['type'] === 'message' &&
    payload['role'] === 'developer' &&
    carriesRouteDirective(payload['content'])
  );
}

/** Whether `entry` is timestamped inside `period`; an entry with no readable timestamp is not. */
function isLoggedInPeriod(entry: Fields, period: PuniUsagePeriod): boolean {
  const spelled = entry['timestamp'];
  return typeof spelled === 'string' && isInPeriod(readInstant(spelled), period);
}

const rootOf = (value: unknown): string =>
  typeof value === 'string' && value !== '' ? value : unknownRoot;

/**
 * Claude Code repeats usage per streamed block, output growing: per session and `requestId` the
 * largest-output line counts. A Codex row advances `total_token_usage`; a fall restarts from zero.
 */
export function createUsageCollector(
  period: PuniUsagePeriod,
  repositorySlug: string,
): PuniUsageCollector {
  const escaped = repositorySlug.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const pullRequestLink = new RegExp(`github\\.com/${escaped}/pull/(\\d+)`, 'gu');
  const rows: PuniUsageRow[] = [];
  const unreadableLines: PuniHarnessLogLocation[] = [];
  const references = new Map<
    string,
    { harness: PuniAgentHarness; sessionId: string; pulls: Set<number> }
  >();
  interface ClaudeRequest {
    readonly row: PuniUsageRow;
    readonly instant: number;
  }
  const requests = new Map<string, ClaudeRequest>();
  const hookFirings = new Map<string, PuniHookFiring>();
  const countHookFiring = (harness: PuniAgentHarness, root: string): void => {
    const key = `${harness}\0${root}`;
    const firings = (hookFirings.get(key)?.firings ?? 0) + 1;
    hookFirings.set(key, { harness, root, firings });
  };

  const parse = (raw: string, at: PuniHarnessLogLocation): Fields | undefined => {
    if (raw.trim() === '') return undefined;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (cause) {
      if (!isSyntaxError(cause)) throw cause;
      unreadableLines.push(at);
      return undefined;
    }
    return isRecord(value) ? value : undefined;
  };
  const linkedPulls = (raw: string): number[] =>
    raw.includes('/pull/')
      ? [...raw.matchAll(pullRequestLink)].map((match) => Number(match[1]))
      : [];
  const addReferences = (harness: PuniAgentHarness, sessionId: string, pulls: Iterable<number>) => {
    const key = `${harness}\0${sessionId}`;
    const known = references.get(key) ?? { harness, sessionId, pulls: new Set<number>() };
    for (const pull of pulls) known.pulls.add(pull);
    references.set(key, known);
  };

  const readClaudeLine = (raw: string, at: PuniHarnessLogLocation): void => {
    const entry = parse(raw, at);
    if (entry === undefined) return;
    const pulls = linkedPulls(raw);
    if (pulls.length > 0 && typeof entry['sessionId'] === 'string') {
      addReferences('claude-code', entry['sessionId'], pulls);
    }
    if (isClaudeRouteHook(entry) && isLoggedInPeriod(entry, period)) {
      countHookFiring('claude-code', rootOf(entry['cwd']));
    }
    if (entry['type'] !== 'assistant') return;
    const sessionId = readName(entry, 'sessionId', '', at);
    const { spelled, instant } = readTimestamp(entry, at);
    const message = readFields(entry['message'], 'message', at);
    const model = readName(message, 'model', 'message.', at);
    const tokens = readClaudeTokens(readFields(message['usage'], 'message.usage', at), at);
    if (entry['requestId'] === undefined) {
      if (!isNoUsage(tokens)) malformed(at, 'has usage but no requestId');
      return;
    }
    const requestId = readName(entry, 'requestId', '', at);
    const key = `${sessionId}\0${requestId}`;
    const earlier = requests.get(key);
    if (earlier !== undefined && !sameInput(earlier.row.tokens, tokens)) {
      malformed(
        at,
        `repeats request ${requestId} of ${earlier.row.source.path}:${String(earlier.row.source.line)} with other input counts`,
      );
    }
    if (earlier !== undefined && earlier.row.tokens.output > tokens.output) return;
    const row: PuniUsageRow = {
      harness: 'claude-code',
      sessionId,
      model,
      instant: spelled,
      branch: readBranch(entry['gitBranch'], 'gitBranch', at),
      tokens,
      source: at,
    };
    requests.set(key, { row, instant });
  };

  const startCodexRollout = (): PuniCodexRolloutReader => {
    let sessionId: string | undefined;
    let branch: string | null = null;
    let model: string | undefined;
    let previous: CodexTotals | undefined;
    let root = unknownRoot;
    const pulls = new Set<number>();
    return {
      readLine(raw, at) {
        const entry = parse(raw, at);
        for (const pull of linkedPulls(raw)) pulls.add(pull);
        if (entry === undefined) return;
        const payload = entry['payload'];
        if (entry['type'] === 'session_meta') {
          const meta = readFields(payload, 'payload', at);
          sessionId = readName(meta, 'id', 'payload.', at);
          root = rootOf(meta['cwd']);
          const git = meta['git'];
          branch =
            git === undefined
              ? null
              : readBranch(readFields(git, 'payload.git', at)['branch'], 'payload.git.branch', at);
          return;
        }
        if (isCodexRouteHook(entry) && isLoggedInPeriod(entry, period)) {
          countHookFiring('codex', root);
          return;
        }
        if (entry['type'] === 'turn_context') {
          model = readName(readFields(payload, 'payload', at), 'model', 'payload.', at);
          return;
        }
        if (
          entry['type'] !== 'event_msg' ||
          !isRecord(payload) ||
          payload['type'] !== 'token_count'
        ) {
          return;
        }
        const info = payload['info'];
        if (info === null || info === undefined) return;
        if (sessionId === undefined || model === undefined) {
          malformed(at, 'counts tokens before the rollout names its session and model');
        }
        const { spelled, instant } = readTimestamp(entry, at);
        const totals = readCodexTotals(readFields(info, 'payload.info', at), at);
        const base = previous === undefined || totals.total < previous.total ? undefined : previous;
        previous = totals;
        const advance = (key: keyof CodexTotals): number => totals[key] - (base?.[key] ?? 0);
        const [input, cached, written, output] = [
          advance('input'),
          advance('cached'),
          advance('written'),
          advance('output'),
        ];
        if (input < 0 || cached < 0 || written < 0 || output < 0) {
          malformed(at, 'has a cumulative count lower than the one before while its total is not');
        }
        const tokens: PuniUsageTokens = {
          input: Math.max(input - cached, 0),
          cacheWrite: written,
          cacheWriteExtended: 0,
          cacheRead: cached,
          output,
        };
        if (isNoUsage(tokens) || !isInPeriod(instant, period)) return;
        rows.push({
          harness: 'codex',
          sessionId,
          model,
          instant: spelled,
          branch,
          tokens,
          source: at,
        });
      },
      finish() {
        if (sessionId !== undefined && pulls.size > 0) addReferences('codex', sessionId, pulls);
      },
    };
  };

  return {
    readClaudeLine,
    startCodexRollout,
    collect() {
      const claudeRows = [...requests.values()]
        .filter(({ row, instant }) => !isNoUsage(row.tokens) && isInPeriod(instant, period))
        .map(({ row }) => row);
      const sessions: PuniSessionReferences[] = [...references.values()]
        .map(({ harness, sessionId, pulls }) => ({
          harness,
          sessionId,
          pullRequests: [...pulls].sort((left, right) => left - right),
        }))
        .sort((left, right) => left.sessionId.localeCompare(right.sessionId));
      return {
        rows: [...rows, ...claudeRows].sort(
          (left, right) => readInstant(left.instant) - readInstant(right.instant),
        ),
        sessions,
        hookFirings: [...hookFirings.values()].sort(
          (left, right) =>
            left.harness.localeCompare(right.harness) || left.root.localeCompare(right.root),
        ),
        unreadableLines: [...unreadableLines],
      };
    },
  };
}

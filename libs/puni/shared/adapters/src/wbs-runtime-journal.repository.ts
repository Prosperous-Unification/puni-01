import { Database } from 'bun:sqlite';
import { isDeepStrictEqual } from 'node:util';

import { describeCause, scrubbedFields } from '@puni-monorepo/shared-failures';
import { type } from 'arktype';
import { PuniWbsJournalFailed } from './failures';

export type PuniWbsMcpCall = (
  tool: string,
  input: Readonly<Record<string, unknown>>,
) => Promise<unknown>;
const fields = type('Record<string, unknown>');
const targetFields = type('Record<string, string>');
const runtimeIntent = type({
  tool: '"acquireRuntimeAuthority" | "applyRuntimeCommands"',
  input: fields.and({
    id: 'string',
    personId: 'string',
    expectedLedgerId: 'string',
    commandId: 'string',
  }),
});
const runtimeVerdict = type({ kind: '"accepted"', receipt: fields })
  .or({ kind: '"refused"', status: 'number', error: 'string' })
  .or({ kind: '"uncertain"' });

export type PuniWbsRuntimeIntent = typeof runtimeIntent.infer;
export type PuniWbsRuntimeVerdict = typeof runtimeVerdict.infer;

interface PuniWbsRunBudget {
  readonly toolCalls: number;
  readonly contextTokens: number;
}

const defaultBudget: PuniWbsRunBudget = { toolCalls: 24, contextTokens: 768 };
const recoveryCalls = 1;

export function wbsObject(value: unknown): Record<string, unknown> | undefined {
  const checked = fields(value);
  return checked instanceof type.errors ? undefined : checked;
}

function failJournal(reason: string): never {
  throw new PuniWbsJournalFailed({ details: { reason } });
}

function classify(answer: unknown, intent: PuniWbsRuntimeIntent): PuniWbsRuntimeVerdict {
  const reply = wbsObject(answer);
  const content = wbsObject(reply?.['structuredContent']);
  if (reply?.['isError'] === true) {
    const status = content?.['status'];
    const code = wbsObject(content?.['refusal'])?.['error'];
    if (
      typeof status === 'number' &&
      Number.isInteger(status) &&
      status >= 400 &&
      status < 500 &&
      typeof code === 'string'
    )
      return { kind: 'refused', status, error: code };
    return { kind: 'uncertain' };
  }
  const receipt = wbsObject(content?.['result']);
  const scope = wbsObject(receipt?.['scope']);
  const action = wbsObject(intent.input['action']);
  const acceptance = wbsObject(receipt?.['acceptance']);
  const expectedKind = intent.tool === 'acquireRuntimeAuthority' ? 'authority' : action?.['kind'];
  if (
    receipt?.['schemaVersion'] === 2 &&
    receipt['commandId'] === intent.input.commandId &&
    receipt['ledgerId'] === intent.input.expectedLedgerId &&
    scope?.['workPackageId'] === intent.input.id &&
    scope['personId'] === intent.input.personId &&
    acceptance !== undefined &&
    acceptance['kind'] === expectedKind &&
    (expectedKind !== 'write' || isDeepStrictEqual(acceptance['claim'], action?.['claim']))
  )
    return { kind: 'accepted', receipt };
  return { kind: 'uncertain' };
}

/** One local run's exact outbound WBS intents. A restart reconciles before sending anything. */
export function openWbsRuntimeJournal(path: string) {
  const db = new Database(path, { create: true, strict: true });
  try {
    db.run(`PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS wbs_intent (
        ledger TEXT NOT NULL,
        work_package TEXT NOT NULL,
        person TEXT NOT NULL,
        command TEXT NOT NULL,
        intent TEXT NOT NULL,
        verdict TEXT,
        PRIMARY KEY (ledger, work_package, person, command)
      );
      CREATE TABLE IF NOT EXISTS wbs_workflow_identity (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        run_id TEXT NOT NULL,
        target TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wbs_run_limits (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        calls_limit INTEGER NOT NULL,
        context_limit INTEGER NOT NULL,
        calls_used INTEGER NOT NULL DEFAULT 0,
        context_used INTEGER NOT NULL DEFAULT 0,
        delivered_projection TEXT
      );
      CREATE TABLE IF NOT EXISTS wbs_event_cursor (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        ledger TEXT NOT NULL,
        seq INTEGER NOT NULL
      );`);
  } catch (cause) {
    db.close();
    throw cause;
  }
  const insert = db.query(`INSERT INTO wbs_intent(ledger,work_package,person,command,intent)
    VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`);
  const read = db.query<
    { intent: string; verdict: string | null },
    [string, string, string, string]
  >(
    'SELECT intent,verdict FROM wbs_intent WHERE ledger=? AND work_package=? AND person=? AND command=?',
  );
  const settle = db.query(`UPDATE wbs_intent SET verdict=?
    WHERE ledger=? AND work_package=? AND person=? AND command=? AND verdict IS NULL`);
  function takeCall(mode: 'ordinary' | 'recovery') {
    const updated = db.run(
      'UPDATE wbs_run_limits SET calls_used=calls_used+1 WHERE id=1 AND calls_used < calls_limit-?',
      [mode === 'recovery' ? 0 : recoveryCalls],
    );
    if (updated.changes === 0) failJournal('WBS run tool-call budget exhausted');
  }
  return {
    close: () => {
      db.close();
    },
    configureBudget(given?: Partial<PuniWbsRunBudget>) {
      const limit = { ...defaultBudget, ...given };
      if (
        !Number.isSafeInteger(limit.toolCalls) ||
        limit.toolCalls <= recoveryCalls ||
        !Number.isSafeInteger(limit.contextTokens) ||
        limit.contextTokens < 1
      )
        failJournal('WBS run budgets must be positive integers and keep one receipt call');
      db.run(
        'INSERT INTO wbs_run_limits(id,calls_limit,context_limit) VALUES (1,?,?) ON CONFLICT DO NOTHING',
        [limit.toolCalls, limit.contextTokens],
      );
      if (given === undefined) return;
      const stored = db
        .query<{ calls_limit: number; context_limit: number }, []>(
          'SELECT calls_limit,context_limit FROM wbs_run_limits WHERE id=1',
        )
        .get();
      if (stored?.calls_limit !== limit.toolCalls || stored.context_limit !== limit.contextTokens)
        failJournal('WBS run budget differs from the retained budget');
    },
    takeToolCall: () => {
      takeCall('ordinary');
    },
    /** A conservative UTF-8 byte upper bound for the WBS projection exposed to the workflow. */
    reserveProjection(value: Readonly<Record<string, string>>) {
      const projection = JSON.stringify(scrubbedFields(value));
      const cost = new TextEncoder().encode(projection).length;
      const updated = db.run(
        `UPDATE wbs_run_limits
        SET context_used=CASE WHEN delivered_projection IS NULL THEN context_used+? ELSE context_used END,
          delivered_projection=?
        WHERE id=1 AND (delivered_projection=? OR
          (delivered_projection IS NULL AND context_used+? <= context_limit))`,
        [cost, projection, projection, cost],
      );
      if (updated.changes === 0) failJournal('WBS run context-token budget exhausted');
    },
    eventCursor(ledger: string): number {
      const row = db
        .query<{ ledger: string; seq: number }, []>(
          'SELECT ledger,seq FROM wbs_event_cursor WHERE id=1',
        )
        .get();
      if (row !== null && row.ledger !== ledger) failJournal('WBS event cursor ledger changed');
      return row?.seq ?? -1;
    },
    advanceEvents(ledger: string, previous: number, next: number, projection: unknown) {
      if (next < previous) failJournal('WBS event cursor moved backwards');
      db.transaction(() => {
        const confirmed = db.run(
          `INSERT INTO wbs_event_cursor(id,ledger,seq) VALUES (1,?,?)
          ON CONFLICT(id) DO UPDATE SET seq=excluded.seq
          WHERE wbs_event_cursor.ledger=excluded.ledger AND wbs_event_cursor.seq=?`,
          [ledger, next, previous],
        );
        if (confirmed.changes === 0)
          failJournal('WBS event cursor was advanced by another process');
        const cost = new TextEncoder().encode(JSON.stringify(scrubbedFields(projection))).length;
        const charged = db.run(
          `UPDATE wbs_run_limits SET context_used=context_used+?
          WHERE id=1 AND context_used+? <= context_limit`,
          [cost, cost],
        );
        if (charged.changes === 0) failJournal('WBS run context-token budget exhausted');
      }).immediate();
    },
    latestIntent(
      scope: Pick<PuniWbsRuntimeIntent['input'], 'expectedLedgerId' | 'id' | 'personId'>,
      operation: string,
    ) {
      const row = db
        .query<
          { intent: string; verdict: string | null; ordinal: number },
          [string, string, string, string, string, string]
        >(
          `SELECT intent,verdict,COUNT(*) OVER() AS ordinal FROM wbs_intent
         WHERE ledger=? AND work_package=? AND person=?
           AND (command=? OR substr(command,1,length(?)+1)=?||':')
         ORDER BY rowid DESC LIMIT 1`,
        )
        .get(scope.expectedLedgerId, scope.id, scope.personId, operation, operation, operation);
      return row === null
        ? undefined
        : {
            intent: runtimeIntent.assert(JSON.parse(row.intent)),
            verdict:
              row.verdict === null ? undefined : runtimeVerdict.assert(JSON.parse(row.verdict)),
            ordinal: row.ordinal,
          };
    },
    /** Allocates a run identity before dispatch and keeps it through a runner restart. */
    bindRun(target: Readonly<Record<string, string>>) {
      db.run('INSERT INTO wbs_workflow_identity VALUES (1,?,?) ON CONFLICT DO NOTHING', [
        crypto.randomUUID(),
        JSON.stringify(scrubbedFields(target)),
      ]);
      const row = db
        .query<{ run_id: string; target: string }, []>(
          'SELECT run_id,target FROM wbs_workflow_identity WHERE id=1',
        )
        .get();
      if (row === null || !isDeepStrictEqual(JSON.parse(row.target), target))
        failJournal('WBS journal is already bound to a different workflow target');
      return row.run_id;
    },
    readRun() {
      const row = db
        .query<{ run_id: string; target: string }, []>(
          'SELECT run_id,target FROM wbs_workflow_identity WHERE id=1',
        )
        .get();
      return row === null
        ? undefined
        : { runId: row.run_id, target: targetFields.assert(JSON.parse(row.target)) };
    },
    /** An absent receipt leaves the intent uncertain. Only a fresh intent can dispatch a write. */
    async deliver(
      candidate: PuniWbsRuntimeIntent,
      call: PuniWbsMcpCall,
      budget?: 'run-budget',
    ): Promise<PuniWbsRuntimeVerdict> {
      const intent = structuredClone(candidate);
      const { id, personId, expectedLedgerId, commandId } = intent.input;
      const key = [expectedLedgerId, id, personId, commandId] as const;
      const fresh = db
        .transaction(() => {
          const saved = insert.run(...key, JSON.stringify(scrubbedFields(intent))).changes === 1;
          if (saved && budget !== undefined) takeCall('ordinary');
          return saved;
        })
        .immediate();
      const stored = read.get(...key);
      if (stored === null || !isDeepStrictEqual(JSON.parse(stored.intent), intent))
        failJournal(`WBS command ${commandId} already has a different retained intent`);
      if (stored.verdict !== null) return runtimeVerdict.assert(JSON.parse(stored.verdict));
      const invoke = async (
        tool: string,
        input: PuniWbsRuntimeIntent['input'] | Record<string, string>,
      ) => {
        try {
          return classify(await call(tool, input), intent);
        } catch (cause) {
          return { kind: 'uncertain', reason: describeCause(cause) } as const;
        }
      };
      if (fresh) {
        const direct = await invoke(intent.tool, intent.input);
        if (direct.kind !== 'uncertain') {
          settle.run(JSON.stringify(scrubbedFields(direct)), ...key);
          return direct;
        }
      }
      if (budget !== undefined) takeCall('recovery');
      const recovered = await invoke('lookupRuntimeReceipt', {
        id,
        personId,
        expectedLedgerId,
        commandId,
      });
      if (recovered.kind === 'accepted') {
        settle.run(JSON.stringify(scrubbedFields(recovered)), ...key);
        return recovered;
      }
      return { kind: 'uncertain' };
    },
  };
}

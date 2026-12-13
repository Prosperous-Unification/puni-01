import { expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openWbsRuntimeJournal, type PuniWbsRuntimeIntent } from './wbs-runtime-journal.repository';

test('[p20] a lost write is recovered by its original command ID after restarting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'puni-wbs-runtime-'));
  const path = join(dir, 'runtime.db');
  const intent: PuniWbsRuntimeIntent = {
    tool: 'applyRuntimeCommands',
    input: {
      commandId: 'complete',
      expectedLedgerId: 'ledger',
      id: 'package',
      personId: 'agent',
      action: { kind: 'write' },
    },
  };
  const receipt = {
    schemaVersion: 2,
    commandId: 'complete',
    ledgerId: 'ledger',
    scope: { workPackageId: 'package', personId: 'agent' },
    acceptance: { kind: 'write' },
  };
  const calls: string[] = [];
  let replyAvailable = false;
  const send = (name: string) => {
    calls.push(name);
    if (name === 'applyRuntimeCommands')
      return Promise.reject(new Error('connection dropped after commit'));
    return Promise.resolve(
      replyAvailable
        ? { structuredContent: { ['result']: receipt } }
        : {
            isError: true,
            structuredContent: { status: 404, refusal: { error: 'runtime_receipt_not_found' } },
          },
    );
  };
  try {
    const journal = openWbsRuntimeJournal(path);
    const target = { workflow: 'implement' };
    const runId = journal.bindRun(target);
    try {
      expect(await journal.deliver(intent, send)).toEqual({ kind: 'uncertain' });
    } finally {
      journal.close();
    }
    const restarted = openWbsRuntimeJournal(path);
    try {
      expect(restarted.bindRun(target)).toBe(runId);
      replyAvailable = true;
      expect(await restarted.deliver(intent, send)).toEqual({ kind: 'accepted', receipt });
      expect(await restarted.deliver(intent, send)).toEqual({ kind: 'accepted', receipt });
      expect(calls).toEqual([
        'applyRuntimeCommands',
        'lookupRuntimeReceipt',
        'lookupRuntimeReceipt',
      ]);
      await rejects(
        restarted.deliver({ ...intent, input: { ...intent.input, changed: true } }, send),
        /already has a different retained intent/u,
      );
    } finally {
      restarted.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[p10] [smoke] reserves a receipt lookup and rolls back an intent that cannot dispatch within budget', async () => {
  const journal = openWbsRuntimeJournal(':memory:');
  try {
    journal.configureBudget({ toolCalls: 3, contextTokens: 40 });
    journal.reserveProjection({ stepId: 'dev' });
    journal.reserveProjection({ stepId: 'dev' });
    throws(() => {
      journal.advanceEvents('ledger', -1, 0, { value: 'x'.repeat(40) });
    }, /context-token budget exhausted/u);
    expect(journal.eventCursor('ledger')).toBe(-1);
    journal.takeToolCall();
    const command: PuniWbsRuntimeIntent = {
      tool: 'applyRuntimeCommands',
      input: {
        commandId: 'result',
        id: 'wp',
        personId: 'agent',
        expectedLedgerId: 'ledger',
        action: { kind: 'write' },
      },
    };
    const calls: string[] = [];
    const send = (name: string) => {
      calls.push(name);
      return Promise.reject(new Error('network unavailable'));
    };
    expect(await journal.deliver(command, send, 'run-budget')).toEqual({ kind: 'uncertain' });
    expect(calls).toEqual(['applyRuntimeCommands', 'lookupRuntimeReceipt']);
    const next = { ...command, input: { ...command.input, commandId: 'next' } };
    await rejects(journal.deliver(next, send, 'run-budget'), /tool-call budget exhausted/u);
    expect(journal.latestIntent(command.input, 'next')).toBeUndefined();
    expect(calls).toHaveLength(2);
  } finally {
    journal.close();
  }
});

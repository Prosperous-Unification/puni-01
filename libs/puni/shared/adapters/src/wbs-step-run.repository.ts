import type {
  PuniWbsEventPage,
  PuniWbsPlans,
  PuniWbsRunReference,
  PuniWbsServer,
} from '@puni-monorepo/shared-ports';

import {
  type PuniWbsConnect,
  safeEndpoint,
  refused,
  retryable,
  requireReceipt,
  readState,
} from './wbs-runtime-mcp.repository';
import {
  openWbsRuntimeJournal,
  wbsObject as object,
  type PuniWbsRuntimeIntent,
} from './wbs-runtime-journal.repository';

const transitions = [
  'claimed',
  'started',
  'completed',
  'blocked',
  'released',
  'claim_expired',
] as const;

export function createWbsStepRuns(
  withMcp: PuniWbsConnect,
): Required<Pick<PuniWbsPlans, 'startStep' | 'completeStep' | 'readStepEvents' | 'blockStep'>> {
  async function settleStep(
    server: PuniWbsServer,
    reference: PuniWbsRunReference,
    completion?: { pullNumber: number; head: string },
  ) {
    const request = `completing WBS work for run ${reference.runId}`;
    const mcpUrl = safeEndpoint(server.mcpUrl, request);
    const journal = openWbsRuntimeJournal(reference.journalPath);
    try {
      journal.configureBudget();
      const run = journal.readRun();
      if (run === undefined || run.runId !== reference.runId || run.target['mcpUrl'] !== mcpUrl)
        return refused(
          request,
          'the workflow journal does not belong to this run and WBS endpoint',
        );
      const { id, personId, expectedLedgerId, workItemId, stepId } = run.target;
      if (
        id === undefined ||
        personId === undefined ||
        expectedLedgerId === undefined ||
        workItemId === undefined ||
        stepId === undefined
      )
        return refused(request, 'the workflow journal has an incomplete Step identity');
      const pins = { id, personId, expectedLedgerId };
      const claimIntent = journal.latestIntent(pins, `${run.runId}:claim`)?.intent;
      if (claimIntent === undefined)
        return refused(request, 'the Step has no retained claim intent');
      await withMcp(server, request, async (call) => {
        const receipt = requireReceipt(
          await journal.deliver(claimIntent, call, 'run-budget'),
          request,
          claimIntent.input.commandId,
        );
        const acceptance = object(receipt['acceptance']);
        const claim = object(acceptance?.['claim']);
        if (claim?.['workItemId'] !== workItemId || claim['stepId'] !== stepId)
          return refused(request, 'the WBS receipt does not identify the claimed Step');
        const operation = `${run.runId}:projection`;
        const retained = journal.latestIntent(pins, operation);
        if (retained !== undefined && !retryable(retained.verdict)) {
          const evidence = object(object(retained.intent.input['action'])?.['completion']);
          if (
            completion === undefined
              ? evidence !== undefined
              : evidence?.['head'] !== completion.head ||
                evidence['pullNumber'] !== completion.pullNumber
          )
            return refused(
              request,
              'resolve the retained completion with its original PR number and head',
            );
          requireReceipt(
            await journal.deliver(retained.intent, call, 'run-budget'),
            request,
            retained.intent.input.commandId,
          );
          return;
        }
        const commandId =
          retained === undefined ? operation : `${operation}:${String(retained.ordinal)}`;
        journal.takeToolCall();
        const state = await readState(call, request, { id, personId, expectedLedgerId });
        const generation = state.authority['generation'];
        const ownerId = state.authority['ownerId'];
        if (
          state.ledgerId !== expectedLedgerId ||
          ownerId !== `puni-01:${personId}` ||
          typeof generation !== 'number'
        )
          return refused(request, 'the runner no longer holds the pinned WBS authority');
        requireReceipt(
          await journal.deliver(
            {
              tool: 'applyRuntimeCommands',
              input: {
                ...pins,
                schemaVersion: 1,
                commandId,
                authority: { ownerId, generation },
                expectedBasis: state.basis,
                action: {
                  kind: 'write',
                  claim,
                  commands: [
                    completion === undefined
                      ? { kind: 'setStepBlocked', workItemId, stepId, isBlocked: true }
                      : { kind: 'setProgress', workItemId, stepId, state: 'done' },
                    { kind: 'releaseWorkItem', workItemId, personId, steps: [stepId] },
                  ],
                  ...(completion === undefined ? {} : { completion }),
                },
              },
            },
            call,
            'run-budget',
          ),
          request,
          commandId,
        );
      });
    } finally {
      journal.close();
    }
  }

  return {
    async startStep(server, target) {
      const {
        journalPath,
        budget,
        workPackageId: id,
        personId,
        node,
        workflow,
        definitionDigest,
      } = target;
      const request = `starting workflow ${workflow} in WBS work package ${id}`;
      const mcpUrl = safeEndpoint(server.mcpUrl, request);
      const journal = openWbsRuntimeJournal(journalPath);
      try {
        journal.configureBudget(budget);
        return await withMcp(server, request, async (call) => {
          const retainedTarget = journal.readRun()?.target;
          let target = node;
          if (
            target === undefined &&
            retainedTarget?.['workItemId'] !== undefined &&
            retainedTarget['stepId'] !== undefined
          ) {
            target = { workItemId: retainedTarget['workItemId'], stepId: retainedTarget['stepId'] };
          }
          if (target === undefined) {
            journal.takeToolCall();
            const reply = object(
              await call('readNextRuntimeStepWorkflow', {
                id,
                personId,
                workflow,
                definitionDigest,
              }),
            );
            const projection = object(object(reply?.['structuredContent'])?.['result']);
            if (reply?.['isError'] === true || projection === undefined)
              return refused(request, 'WBS returned no typed ready Step projection');
            if (projection['candidate'] === null) return null;
            const candidate = object(projection['candidate']);
            const definition = object(candidate?.['definition']);
            const workItemId = candidate?.['workItemId'];
            const stepId = candidate?.['stepId'];
            if (
              definition?.['workflow'] !== workflow ||
              definition['definitionDigest'] !== definitionDigest ||
              typeof workItemId !== 'string' ||
              typeof stepId !== 'string'
            )
              return refused(request, 'WBS returned a ready Step for a different workflow version');
            target = { workItemId, stepId };
          }
          const { workItemId, stepId } = target;
          if (
            retainedTarget !== undefined &&
            (retainedTarget['mcpUrl'] !== mcpUrl ||
              retainedTarget['id'] !== id ||
              retainedTarget['personId'] !== personId ||
              retainedTarget['workflow'] !== workflow ||
              retainedTarget['definitionDigest'] !== definitionDigest ||
              retainedTarget['workItemId'] !== workItemId ||
              retainedTarget['stepId'] !== stepId)
          )
            return refused(request, 'the workflow journal is bound to a different WBS target');

          const retainedRun = journal.readRun();
          if (retainedRun?.target['expectedLedgerId'] !== undefined) {
            const pins = { id, personId, expectedLedgerId: retainedRun.target['expectedLedgerId'] };
            const claim = journal.latestIntent(pins, `${retainedRun.runId}:claim`);
            if (claim?.verdict === undefined && claim !== undefined)
              requireReceipt(
                await journal.deliver(claim.intent, call, 'run-budget'),
                request,
                claim.intent.input.commandId,
              );
            const authority = journal.latestIntent(pins, `${retainedRun.runId}:authority`);
            if (authority?.verdict === undefined && authority !== undefined)
              requireReceipt(
                await journal.deliver(authority.intent, call, 'run-budget'),
                request,
                authority.intent.input.commandId,
              );
          }
          journal.reserveProjection({ workItemId, stepId });
          journal.takeToolCall();
          const state = await readState(call, request, { id, personId });
          const expectedLedgerId = state.ledgerId;
          const runId = journal.bindRun({
            mcpUrl,
            id,
            personId,
            workItemId,
            stepId,
            workflow,
            definitionDigest,
            expectedLedgerId,
          });
          const pins = { id, personId, expectedLedgerId };
          const common = { ...pins, schemaVersion: 1 };
          const ownerId = `puni-01:${personId}`;
          async function deliver(
            tool: PuniWbsRuntimeIntent['tool'],
            suffix: string,
            fields: Record<string, unknown>,
          ) {
            const operation = `${runId}:${suffix}`;
            const retained = journal.latestIntent(pins, operation);
            const retry = retained !== undefined && retryable(retained.verdict);
            const commandId = retry ? `${operation}:${String(retained.ordinal)}` : operation;
            const intent =
              retained !== undefined && !retry
                ? retained.intent
                : { tool, input: { ...fields, ...common, commandId } };
            return requireReceipt(
              await journal.deliver(intent, call, 'run-budget'),
              request,
              intent.input.commandId,
            );
          }
          let authority = state.authority;
          if (authority['kind'] === 'uninitialized') {
            const receipt = await deliver('acquireRuntimeAuthority', 'authority', {
              ownerId,
              expectedGeneration: null,
            });
            authority = object(object(receipt['acceptance'])?.['authority']) ?? {};
          }
          const generation = authority['generation'];
          if (authority['ownerId'] !== ownerId || typeof generation !== 'number')
            return refused(request, 'WBS runtime authority is held by another runner');
          const grant = { ownerId, generation };
          const priorClaim = journal.latestIntent(pins, `${runId}:claim`);
          const receipt = await deliver('applyRuntimeCommands', 'claim', {
            authority: grant,
            expectedBasis: state.basis,
            action: {
              kind: 'claim',
              workItemId,
              stepId,
              parentClaimId: null,
              execution: { storeId: 'puni-01', runId, attemptId: runId, sessionId: runId },
              workflow: { workflow, definitionDigest },
            },
          });
          const acceptance = object(receipt['acceptance']);
          const claim = object(acceptance?.['claim']);
          const basisAfter = acceptance?.['basisAfter'];
          if (
            acceptance?.['kind'] !== 'claim' ||
            typeof basisAfter !== 'string' ||
            claim?.['workItemId'] !== workItemId ||
            claim['stepId'] !== stepId
          )
            return refused(request, 'the WBS receipt does not identify the claimed Step');
          if (
            priorClaim?.verdict?.kind === 'accepted' &&
            priorClaim.intent.input.commandId === receipt['commandId'] &&
            !state.claimIds.includes(String(claim['claimId']))
          )
            return refused(request, 'the retained WBS Step claim is no longer active');
          return { runId, workItemId, stepId };
        });
      } finally {
        journal.close();
      }
    },

    async readStepEvents(server, reference) {
      const request = `reading WBS transitions for run ${reference.runId}`;
      const mcpUrl = safeEndpoint(server.mcpUrl, request);
      const journal = openWbsRuntimeJournal(reference.journalPath);
      try {
        journal.configureBudget();
        const run = journal.readRun();
        if (run?.runId !== reference.runId || run.target['mcpUrl'] !== mcpUrl)
          return refused(
            request,
            'the workflow journal does not belong to this run and WBS endpoint',
          );
        const { id, personId, expectedLedgerId } = run.target;
        if (id === undefined || personId === undefined || expectedLedgerId === undefined)
          return refused(request, 'the workflow journal has an incomplete WBS identity');
        const pins = { id, personId, expectedLedgerId };
        return await withMcp(server, request, async (call) => {
          const after = journal.eventCursor(expectedLedgerId);
          journal.takeToolCall();
          const reply = object(
            await call('readRuntimeStepWorkflowEvents', { ...pins, after: String(after) }),
          );
          const page = object(object(reply?.['structuredContent'])?.['result']);
          const next = page?.['next'];
          const resync = page?.['resync'];
          const events = page?.['events'];
          if (
            reply?.['isError'] === true ||
            page?.['ledgerId'] !== expectedLedgerId ||
            typeof next !== 'number' ||
            !Number.isSafeInteger(next) ||
            next < after ||
            typeof resync !== 'boolean' ||
            !Array.isArray(events) ||
            events.length > 32
          )
            return refused(request, 'WBS returned an invalid transition page');
          const own: PuniWbsEventPage['transitions'][number][] = [];
          let previous = after;
          for (const row of events) {
            const event = object(row);
            const kind = transitions.find((transition) => transition === event?.['kind']);
            if (kind === undefined || event?.['seq'] !== previous + 1 || resync)
              return refused(request, 'the WBS transition page is discontinuous');
            previous += 1;
            if (event['runId'] === run.runId) own.push(kind);
          }
          if (!resync && next !== previous)
            return refused(request, 'the WBS transition cursor is invalid');
          let liveClaim: boolean | undefined;
          if (resync) {
            journal.takeToolCall();
            const state = await readState(call, request, pins);
            if (state.ledgerId !== expectedLedgerId)
              return refused(request, 'the WBS runtime ledger changed');
            const receipt = journal.latestIntent(pins, `${run.runId}:claim`)?.verdict;
            const claimId =
              receipt?.kind === 'accepted'
                ? object(object(receipt.receipt['acceptance'])?.['claim'])?.['claimId']
                : undefined;
            liveClaim = typeof claimId === 'string' && state.claimIds.includes(claimId);
          }
          let leaseExpiresAt: number | undefined;
          if (reference.renew === true) {
            journal.takeToolCall();
            const renewal = object(await call('postApiClaimsRenew', {}));
            const status = object(object(renewal?.['structuredContent'])?.['result']);
            if (
              renewal?.['isError'] === true ||
              status === undefined ||
              typeof status['leaseExpiresAt'] !== 'number'
            )
              return refused(request, 'WBS reports no renewable lease for this person');
            leaseExpiresAt = status['leaseExpiresAt'];
          }
          const projection = {
            cursor: next,
            resynced: resync,
            transitions: own,
            ...(liveClaim === undefined ? {} : { liveClaim }),
            ...(leaseExpiresAt === undefined ? {} : { leaseExpiresAt }),
          };
          journal.advanceEvents(expectedLedgerId, after, next, projection);
          return projection;
        });
      } finally {
        journal.close();
      }
    },

    completeStep: (server, completion) => {
      const { pullNumber, head } = completion;
      return settleStep(server, completion, { pullNumber, head });
    },
    blockStep: (server, reference) => settleStep(server, reference),
  };
}

import type { PuniWbsServer } from '@puni-monorepo/shared-ports';
import { PuniWbsRequestFailed } from './failures';
import {
  type PuniWbsMcpCall,
  type PuniWbsRuntimeVerdict,
  wbsObject as object,
} from './wbs-runtime-journal.repository';

export function safeEndpoint(url: string, request: string): string {
  const parsed = URL.parse(url);
  if (parsed === null || parsed.username || parsed.password || parsed.search || parsed.hash)
    return refused(request, 'supply a WBS MCP URL without user information, query or fragment');
  return `${parsed.origin}${parsed.pathname.replace(/\/$/u, '')}`;
}

export type PuniWbsConnect = <Value>(
  server: PuniWbsServer,
  request: string,
  run: (call: PuniWbsMcpCall) => Promise<Value>,
) => Promise<Value>;

export function refused(request: string, reason: string): never {
  throw new PuniWbsRequestFailed({ details: { request, reason } });
}

export async function readState(
  call: PuniWbsMcpCall,
  request: string,
  input: Record<string, string>,
) {
  const reply = object(await call('readRuntimeState', input));
  const state = object(object(reply?.['structuredContent'])?.['result']);
  const basis = state?.['basis'];
  const ledgerId = state?.['ledgerId'];
  const authority = object(state?.['authority']);
  if (
    reply?.['isError'] === true ||
    typeof basis !== 'string' ||
    typeof ledgerId !== 'string' ||
    authority === undefined
  )
    return refused(request, 'WBS returned no typed runtime state');
  const entries = Array.isArray(state?.['claims']) ? state['claims'] : [];
  const claimIds = entries.flatMap((entry: unknown) => {
    const id = object(object(entry)?.['claim'])?.['id'];
    return typeof id === 'string' ? [id] : [];
  });
  return { basis, ledgerId, authority, claimIds };
}

export function retryable(verdict: PuniWbsRuntimeVerdict | undefined): boolean {
  return (
    verdict?.kind === 'refused' &&
    (verdict.error === 'runtime_revision_conflict' ||
      verdict.error === 'step_workflow_completion_unverified')
  );
}

export function requireReceipt(verdict: PuniWbsRuntimeVerdict, request: string, commandId: string) {
  if (verdict.kind === 'accepted') return verdict.receipt;
  if (verdict.kind === 'refused')
    return refused(request, `${String(verdict.status)} ${verdict.error}`);
  return refused(
    request,
    `the outcome of WBS command ${commandId} is uncertain; resume to look up its receipt`,
  );
}

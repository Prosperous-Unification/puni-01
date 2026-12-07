import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { PuniToolPermissions } from '@puni-monorepo/shared-ports';

/** The tool permission each ACP tool kind is decided by; a kind not here is denied. */
const permissionOfKind: ReadonlyMap<string, keyof PuniToolPermissions> = new Map([
  ['read', 'read'],
  ['search', 'read'],
  ['edit', 'edit'],
  ['delete', 'edit'],
  ['move', 'edit'],
  ['execute', 'execute'],
  ['fetch', 'fetch'],
]);

/**
 * The answer to an agent's permission request under `tools`: the request's tool kind decides,
 * a kind with no permission (`think`, `other`, `switch_mode`, none) is denied, and the run never
 * waits on a person for it. An allowed kind is answered by the agent's allow-once option, a
 * denied one by its reject-once option, and `cancelled` when the agent offers neither kind.
 */
export function permissionAnswer(
  request: Pick<RequestPermissionRequest, 'toolCall' | 'options'>,
  tools: PuniToolPermissions,
): { readonly allowed: boolean; readonly response: RequestPermissionResponse } {
  const permission = permissionOfKind.get(request.toolCall.kind ?? '');
  const allowed = permission !== undefined && tools[permission] === 'allowed';
  const wanted = allowed ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  const option = wanted
    .map((kind) => request.options.find((candidate) => candidate.kind === kind))
    .find((candidate) => candidate !== undefined);
  return {
    allowed,
    response:
      option === undefined
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId: option.optionId } },
  };
}

/** What one tool call reported, in a `tool_call` or `tool_call_update` session update. */
export interface PuniAcpToolCallReport {
  readonly toolCallId: string;
  readonly kind?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly status?: string | null | undefined;
}

/**
 * Watches one turn's tool calls against `tools`. A permission request puni answers is recorded
 * with {@link PuniAcpToolGuard.answered}; every tool call the agent reports goes to
 * {@link PuniAcpToolGuard.reported}. A tool call of a kind the profile forbids that completes without
 * puni allowing it is a breach: the agent's mode approved it itself, or the agent ignored the
 * denial. The breach is observed, not prevented, since the agent did it before saying so.
 */
export class PuniAcpToolGuard {
  readonly #tools: PuniToolPermissions;
  readonly #kinds = new Map<string, string>();
  readonly #titles = new Map<string, string>();
  readonly #allowed = new Set<string>();
  readonly #denied: string[] = [];
  #breach: string | undefined;

  constructor(tools: PuniToolPermissions) {
    this.#tools = tools;
  }

  /** Records puni's answer to the permission request for tool call `toolCallId`. */
  answered(toolCallId: string, allowed: boolean, label: string): void {
    if (allowed) this.#allowed.add(toolCallId);
    else this.#denied.push(label);
  }

  /** Takes a tool call's report; returns the breach it is, the first time one is found. */
  reported(report: PuniAcpToolCallReport): string | undefined {
    const { toolCallId } = report;
    if (typeof report.kind === 'string') this.#kinds.set(toolCallId, report.kind);
    if (typeof report.title === 'string') this.#titles.set(toolCallId, report.title);
    if (report.status !== 'completed' || this.#breach !== undefined) return undefined;
    const kind = this.#kinds.get(toolCallId) ?? '';
    const permission = permissionOfKind.get(kind);
    if (permission === undefined || this.#tools[permission] === 'allowed') return undefined;
    if (this.#allowed.has(toolCallId)) return undefined;
    this.#breach = `used ${permission} (${this.#titles.get(toolCallId) ?? kind}) without puni allowing it, though the profile forbids ${permission}; give the profile a mode in which the agent asks before using ${permission}`;
    return this.#breach;
  }

  /** The first breach found, if any. */
  get breach(): string | undefined {
    return this.#breach;
  }

  /** The permission requests puni denied this turn, as their labels. */
  get denied(): readonly string[] {
    return this.#denied;
  }
}

import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { PuniToolPermissions } from '@puni-monorepo/shared-ports';

/** A kind not here is denied. */
const permissionOfKind: ReadonlyMap<string, keyof PuniToolPermissions> = new Map([
  ['read', 'read'],
  ['search', 'read'],
  ['edit', 'edit'],
  ['delete', 'edit'],
  ['move', 'edit'],
  ['execute', 'execute'],
  ['fetch', 'fetch'],
]);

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

export interface PuniAcpToolCallReport {
  readonly toolCallId: string;
  readonly kind?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly status?: string | null | undefined;
}

/** A breach is observed, not prevented: the agent did it before saying so. */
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

  answered(toolCallId: string, allowed: boolean, label: string): void {
    if (allowed) this.#allowed.add(toolCallId);
    else this.#denied.push(label);
  }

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

  get breach(): string | undefined {
    return this.#breach;
  }

  get denied(): readonly string[] {
    return this.#denied;
  }
}

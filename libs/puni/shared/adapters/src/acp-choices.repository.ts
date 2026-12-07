import type { PuniAgentName } from '@puni-monorepo/shared-ports';
import { isRecord } from './agent-processes.repository';

/** Gemini CLI offers these outside config options, set by `session/set_model` and `set_mode`. */
export type PuniAcpSessionChoices = ReadonlyMap<string, readonly string[]>;

export const choiceSetters: ReadonlyMap<string, { readonly method: string; readonly key: string }> =
  new Map([
    ['model', { method: 'session/set_model', key: 'modelId' }],
    ['mode', { method: 'session/set_mode', key: 'modeId' }],
  ]);

export function sessionChoicesOf(response: unknown): PuniAcpSessionChoices {
  const choices = new Map<string, readonly string[]>();
  if (!isRecord(response)) return choices;
  const lists = [
    ['model', response['models'], 'availableModels', 'modelId'],
    ['mode', response['modes'], 'availableModes', 'id'],
  ] as const;
  for (const [category, holder, field, key] of lists) {
    if (!isRecord(holder) || !Array.isArray(holder[field])) continue;
    const values: unknown[] = holder[field];
    choices.set(
      category,
      values.flatMap((entry) =>
        isRecord(entry) && typeof entry[key] === 'string' ? [entry[key]] : [],
      ),
    );
  }
  return choices;
}

/** codex-acp's API key method logs the host's Codex in with it, dropping its ChatGPT login. */
export const hostLoginReplacingAgents: ReadonlySet<PuniAgentName> = new Set(['codex']);

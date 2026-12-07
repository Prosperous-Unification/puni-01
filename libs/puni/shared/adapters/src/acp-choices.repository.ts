import type { PuniAgentName } from '@puni-monorepo/shared-ports';
import { isRecord } from './agent-processes.repository';

/**
 * The models and modes a session offers outside its config options, by category: agents that set
 * them through `session/set_model` and `session/set_mode` (Gemini CLI) answer `session/new`,
 * `session/load` and `session/resume` with `models.availableModels` and `modes.availableModes`
 * instead of config options.
 */
export type PuniAcpSessionChoices = ReadonlyMap<string, readonly string[]>;

/** The method and parameter that set a category of {@link PuniAcpSessionChoices}. */
export const choiceSetters: ReadonlyMap<string, { readonly method: string; readonly key: string }> =
  new Map([
    ['model', { method: 'session/set_model', key: 'modelId' }],
    ['mode', { method: 'session/set_mode', key: 'modeId' }],
  ]);

/** The {@link PuniAcpSessionChoices} in a session response, empty when it offers none. */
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

/**
 * The agents an ACP API key would replace the host's own login of: codex-acp's API key method logs
 * the host's Codex in with the key (`~/.codex/auth.json`), dropping its ChatGPT login.
 */
export const hostLoginReplacingAgents: ReadonlySet<PuniAgentName> = new Set(['codex']);

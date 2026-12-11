import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniObservedLogin } from '@puni-monorepo/shared-ports';
import { isRecord } from './agent-processes.repository';
import { PuniProfileUnusable } from './failures';

// What the Claude adapter reads from Claude Code's output and configuration, kept apart from the adapter it serves.

// How a login's `authMethod` from `claude auth status --json` is billed; none for one it does not know.
export function billingOf(authMethod: unknown): PuniObservedLogin['billing'] | undefined {
  if (authMethod === 'claude.ai' || authMethod === 'oauth_token') return 'subscription';
  if (authMethod === 'api_key' || authMethod === 'third_party') return 'metered';
  return undefined;
}

/** The `modelUsage` entry that wrote the most output tokens. */
export function answeringModel(ending: Readonly<Record<string, unknown>>): string | undefined {
  const used = ending['modelUsage'];
  if (!isRecord(used)) return undefined;
  const written = (model: string): number => {
    const usage = used[model];
    return isRecord(usage) && typeof usage['outputTokens'] === 'number' ? usage['outputTokens'] : 0;
  };
  return Object.keys(used).toSorted((left, right) => written(right) - written(left))[0];
}

// Where Claude Code saves the sessions it resumes, made if missing, so a confined round can bind it.
export function claudeSessions(environment: Readonly<Record<string, string | undefined>>): string {
  const home = environment['HOME'];
  const configuration =
    environment['CLAUDE_CONFIG_DIR'] ?? (home === undefined ? undefined : join(home, '.claude'));
  if (configuration === undefined) {
    throw new PuniProfileUnusable({
      details: {
        reason:
          'neither CLAUDE_CONFIG_DIR nor HOME is set, so no Claude Code sessions directory is known',
      },
    });
  }
  const sessions = join(configuration, 'projects');
  mkdirSync(sessions, { recursive: true });
  return sessions;
}

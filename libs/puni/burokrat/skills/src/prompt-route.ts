import { sha256 } from '@puni-monorepo/shared-workflow';

/** Both harnesses' UserPromptSubmit hooks run it and add its plain stdout to the model's context. */
export const routeCommand = 'puni burokrat skills route';

const routeTimeoutSeconds = 30;

export function routeDirective(skillFiles: readonly string[]): string {
  return [
    'PUNI routes every request in this repository through its workflows.',
    'Before any other action this turn, load the `puni` skill unless this conversation already has:',
    'use the Skill tool where the harness has one, otherwise read the file in full:',
    ...skillFiles.map((file) => `- ${file}`),
    'Then follow its routing protocol: run the workflow whose outcome fits the request, and act without one only where the skill says no workflow fits. Say which workflow you chose, or why none fits.',
  ].join('\n');
}

const routeHandler = {
  type: 'command',
  command: routeCommand,
  timeout: routeTimeoutSeconds,
} as const;

export interface PuniRoutedHooks {
  readonly document: Readonly<Record<string, unknown>>;
  /** Index of the UserPromptSubmit group whose only handler is the route hook. */
  readonly group: number;
  readonly changed: boolean;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyHandler(group: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!isRecord(group)) return undefined;
  const handlers: unknown = group['hooks'];
  if (!Array.isArray(handlers) || handlers.length !== 1) return undefined;
  const listed: readonly unknown[] = handlers;
  const handler = listed[0];
  return isRecord(handler) ? handler : undefined;
}

function isCurrent(group: unknown): boolean {
  const handler = onlyHandler(group);
  return (
    isRecord(group) &&
    Object.keys(group).length === 1 &&
    handler !== undefined &&
    Object.keys(handler).length === Object.keys(routeHandler).length &&
    Object.entries(routeHandler).every(([key, value]) => handler[key] === value)
  );
}

/** Keeps every other hook and replaces an earlier version of the route hook in place. */
export function withRouteHook(document: unknown): PuniRoutedHooks | { readonly invalid: string } {
  if (!isRecord(document)) return { invalid: 'it is not a JSON object' };
  const hooks: unknown = document['hooks'] ?? {};
  if (!isRecord(hooks)) return { invalid: '"hooks" is not an object' };
  const listed: unknown = hooks['UserPromptSubmit'] ?? [];
  if (!Array.isArray(listed)) return { invalid: '"hooks.UserPromptSubmit" is not an array' };
  const groups: readonly unknown[] = listed;
  const found = groups.findIndex((group) => onlyHandler(group)?.['command'] === routeCommand);
  if (found !== -1 && isCurrent(groups[found])) return { document, group: found, changed: false };
  const fresh = { hooks: [routeHandler] };
  return {
    document: {
      ...document,
      hooks: {
        ...hooks,
        UserPromptSubmit: found === -1 ? [...groups, fresh] : groups.with(found, fresh),
      },
    },
    group: found === -1 ? groups.length : found,
    changed: true,
  };
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortedKeys(value[key])]),
  );
}

/** Codex's `hook_hash` of the route hook; Codex runs a user's hook only once config.toml trusts it. */
export const codexRouteTrustHash = `sha256:${sha256(
  JSON.stringify(
    sortedKeys({ event_name: 'user_prompt_submit', hooks: [{ ...routeHandler, async: false }] }),
  ),
)}`;

export function codexRouteTrustKey(hooksFile: string, group: number): string {
  return `${hooksFile}:user_prompt_submit:${String(group)}:0`;
}

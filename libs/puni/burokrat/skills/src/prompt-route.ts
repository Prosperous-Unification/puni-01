import { sha256 } from '@puni-monorepo/shared-workflow';

/** Both harnesses' UserPromptSubmit hooks run it and add its plain stdout to the model's context. */
export const routeCommand = 'puni burokrat skills route';

/** Exit 2 blocks the prompt in both harnesses and an older puni exits 2: failures become exit 1. */
const routeHookCommand = `${routeCommand} || exit 1`;

const routeTimeoutSeconds = 30;

/** `records` is the records checkout a session is in; its skill and its commands are the state checkout's. */
export function routeDirective(
  skillFiles: readonly string[],
  { state, records }: { readonly state: string; readonly records?: string | undefined },
): string {
  const [canonical] = skillFiles;
  const place = records === undefined ? 'here' : `in ${state}, which registers this repository`;
  if (canonical === undefined) {
    const command = '`puni burokrat skills install`';
    const run = records === undefined ? command : `${command} there`;
    return `PUNI routes every request in this repository through its workflows, but its \`puni\` skill is not installed ${place}. Before acting on a request that changes anything, say so and run ${run}, then load the skill it installs.`;
  }
  const load =
    records === undefined
      ? [
          'use the Skill tool where the harness has one, otherwise read the file in full:',
          ...skillFiles.map((file) => `- ${file}`),
        ]
      : [
          'read the file in full:',
          `- ${canonical}`,
          `Run every \`puni\` command from ${state}, whose puni.json registers this records repository.`,
        ];
  return [
    'PUNI routes every request in this repository through its workflows.',
    'Before any other action this turn, load the `puni` skill unless this conversation already has:',
    ...load,
    'Then, for a new request, follow its routing protocol: run the workflow or route that fits, and act without one only where the skill allows it. Say which you chose, or why none fits. A reply within a running workflow, or a ticket of one, is no new request.',
  ].join('\n');
}

export function missingStateDirective({
  records,
  clone,
  problems,
}: {
  readonly records: string;
  /** As its own `puni.json` registers it; a records repository need not have one. */
  readonly clone?: { readonly url: string; readonly path: string } | undefined;
  readonly problems: readonly string[];
}): string {
  const remedy =
    clone === undefined
      ? 'clone the system-state repository its AGENTS.md names beside it'
      : `run \`git clone ${clone.url} ${clone.path}\``;
  return [
    `PUNI routes every request in ${records} through its workflows, but no system-state checkout beside it registers it.`,
    ...problems.map((problem) => `- ${problem}`),
    `Before acting on a request that changes anything, say so; ${remedy}, then run \`puni burokrat skills install\` in that checkout and load the skill it installs.`,
  ].join('\n');
}

const routeHandler = {
  type: 'command',
  command: routeHookCommand,
  timeout: routeTimeoutSeconds,
} as const;

export interface PuniRoutedHooks {
  readonly document: Readonly<Record<string, unknown>>;
  /** Where the route hook is among the UserPromptSubmit groups: Codex keys its trust by both. */
  readonly group: number;
  readonly handler: number;
  readonly changed: boolean;
  /** The earlier route hook that stood there, whose trust Codex may hold. */
  readonly replaced?: Readonly<Record<string, unknown>> | undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function handlersOf(group: unknown): readonly unknown[] {
  if (!isRecord(group)) return [];
  const handlers: unknown = group['hooks'];
  return Array.isArray(handlers) ? handlers : [];
}

function runsRoute(handler: unknown): boolean {
  return (
    isRecord(handler) &&
    typeof handler['command'] === 'string' &&
    handler['command'].includes(routeCommand)
  );
}

function isCurrent(handler: unknown): boolean {
  return (
    isRecord(handler) &&
    Object.keys(handler).length === Object.keys(routeHandler).length &&
    Object.entries(routeHandler).every(([key, value]) => handler[key] === value)
  );
}

export function holdsRouteHook(document: unknown): boolean {
  const hooks = isRecord(document) ? document['hooks'] : undefined;
  const groups: unknown = isRecord(hooks) ? hooks['UserPromptSubmit'] : undefined;
  return Array.isArray(groups) && groups.some((group) => handlersOf(group).some(runsRoute));
}

/** Codex keys trust by position: an earlier route hook is replaced in place, other hooks stay. */
export function withRouteHook(
  document: unknown,
  keys: 'by-position' | 'none' = 'none',
): PuniRoutedHooks | { readonly invalid: string } {
  if (!isRecord(document)) return { invalid: 'it is not a JSON object' };
  const hooks: unknown = document['hooks'] ?? {};
  if (!isRecord(hooks)) return { invalid: '"hooks" is not an object' };
  const listed: unknown = hooks['UserPromptSubmit'] ?? [];
  if (!Array.isArray(listed)) return { invalid: '"hooks.UserPromptSubmit" is not an array' };
  const groups: readonly unknown[] = listed;
  const found = groups.flatMap((group, index) =>
    handlersOf(group).flatMap((handler, at) => (runsRoute(handler) ? [[index, at] as const] : [])),
  );
  const [first] = found;
  if (first === undefined) {
    return {
      document: {
        ...document,
        hooks: { ...hooks, UserPromptSubmit: [...groups, { hooks: [routeHandler] }] },
      },
      group: groups.length,
      handler: 0,
      changed: true,
    };
  }
  if (keys === 'by-position' && found.length > 1) {
    const places = found.map(([at, each]) => `group ${String(at)} handler ${String(each)}`);
    return {
      invalid: `the route hook is listed ${String(found.length)} times (${places.join(', ')}); dropping copies would move the hooks Codex trusts by position, so delete all but one`,
    };
  }
  const [group, handler] = first;
  const listedHandler = handlersOf(groups[group])[handler];
  if (found.length === 1 && isCurrent(listedHandler)) {
    return { document, group, handler, changed: false };
  }
  const kept = groups.flatMap((entry, index) => {
    if (!isRecord(entry) || !handlersOf(entry).some(runsRoute)) return [entry];
    const rest = handlersOf(entry).flatMap((each, at) => {
      if (index === group && at === handler) return [routeHandler];
      return runsRoute(each) ? [] : [each];
    });
    return rest.length === 0 ? [] : [{ ...entry, hooks: rest }];
  });
  return {
    document: { ...document, hooks: { ...hooks, UserPromptSubmit: kept } },
    group,
    handler,
    changed: true,
    replaced: isRecord(listedHandler) ? listedHandler : undefined,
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

const codexDefaultTimeoutSeconds = 600;

/**
 * Codex runs a user's hook only once config.toml trusts this hash: `hook_hash` in Codex's
 * codex-rs/hooks/src/engine/discovery.rs, over the normalized handler with `timeout` and `async`. */
export function codexTrustHashOf(handler: Readonly<Record<string, unknown>>): string {
  const normalized = { timeout: codexDefaultTimeoutSeconds, ...handler, async: false };
  return `sha256:${sha256(
    JSON.stringify(sortedKeys({ event_name: 'user_prompt_submit', hooks: [normalized] })),
  )}`;
}

export const codexRouteTrustHash = codexTrustHashOf(routeHandler);

export function codexRouteTrustKey(hooksFile: string, group: number, handler: number): string {
  return `${hooksFile}:user_prompt_submit:${String(group)}:${String(handler)}`;
}

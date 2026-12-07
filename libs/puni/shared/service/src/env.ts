import type { PuniSecretRef } from './contract';

/** Who asked for a call: a person at a terminal, an agent, or a worker running a task. */
export interface PuniServiceCallActor {
  readonly kind: 'person' | 'agent' | 'worker';
  readonly id: string;
}

/** The WBS work item a run is about: its project at a revision, its work package and the work item. */
export interface PuniRunContextSubject {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly workPackageId: string;
  readonly workItemId: string;
}

/**
 * The workflow run a call runs for and when that run started, and, where the caller knows them, the
 * digest of the workflow's description the run started with, the commit its workspace started at,
 * the WBS work item it is about, the absolute path of the run's state file, the task and which
 * attempt at it this is, counted from 1, and the task's execution key: the same each time the
 * task's run is resumed or replayed, so a call with an effect outside the run can carry it as an
 * idempotency key. A record a run files names the run by these, so it reads without the state file.
 */
export interface PuniRunContext {
  readonly runId: string;
  readonly workflow: string;
  readonly startedAt: string;
  readonly definitionDigest?: string | undefined;
  readonly startCommit?: string | undefined;
  readonly subject?: PuniRunContextSubject | undefined;
  readonly state?: string | undefined;
  readonly task?: string | undefined;
  readonly attempt?: number | undefined;
  readonly executionKey?: string | undefined;
}

/**
 * What one service call runs in, as plain JSON so a call can be written down and run elsewhere:
 * the host it runs on (`id`, `platform` as Node names it, and free-form `labels`), the root of
 * the workspace it works in, who asked, the secrets it may use by name, and the workflow run it
 * runs for, when it runs for one. Live capabilities are never in it: they come from the host's
 * container. Secrets are references the call's secrets resolve when they are used, so no value is
 * ever written down with an env.
 */
export interface PuniServiceCallEnv {
  readonly host: {
    readonly id: string;
    readonly platform: string;
    readonly labels: Readonly<Record<string, string>>;
  };
  readonly workspace: { readonly root: string };
  readonly actor: PuniServiceCallActor;
  readonly secrets: Readonly<Record<string, PuniSecretRef>>;
  readonly run?: PuniRunContext | undefined;
}

/** Whether `value` is a plain JSON object. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The strings of `value` by key, or `undefined` when it is not an object of strings. */
function readStrings(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const strings: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return undefined;
    strings[key] = entry;
  }
  return strings;
}

/** The secret reference `value` holds, or `undefined`. */
function readSecretRef(value: unknown): PuniSecretRef | undefined {
  if (!isRecord(value)) return undefined;
  const { provider, path, field, version } = value;
  if (typeof provider !== 'string' || typeof path !== 'string') return undefined;
  if (field !== undefined && typeof field !== 'string') return undefined;
  if (version !== undefined && typeof version !== 'number') return undefined;
  return { provider, path, field, version };
}

/** The run subject `value` holds, or `undefined`. */
function readRunSubject(value: unknown): PuniRunContextSubject | undefined {
  if (!isRecord(value)) return undefined;
  const { projectId, projectRevision, workPackageId, workItemId } = value;
  if (typeof projectId !== 'string' || typeof projectRevision !== 'number') return undefined;
  if (typeof workPackageId !== 'string' || typeof workItemId !== 'string') return undefined;
  return { projectId, projectRevision, workPackageId, workItemId };
}

/**
 * The {@link PuniServiceCallEnv} `value` holds, as a state file or a task sent to another host carries one, or
 * `undefined` when any part of it is not an env's. Every field of {@link PuniServiceCallEnv} is read here, so a
 * field added to it is added here too; the round-trip test of a full env fails until it is.
 */
export function parseEnv(value: unknown): PuniServiceCallEnv | undefined {
  if (!isRecord(value)) return undefined;
  const { host, workspace, actor, secrets, run } = value;
  if (!isRecord(host) || !isRecord(workspace) || !isRecord(actor) || !isRecord(secrets)) {
    return undefined;
  }
  const labels = readStrings(host['labels']);
  const { id, platform } = host;
  const { root } = workspace;
  const { kind, id: actorId } = actor;
  if (typeof id !== 'string' || typeof platform !== 'string' || labels === undefined) {
    return undefined;
  }
  if (typeof root !== 'string' || typeof actorId !== 'string') return undefined;
  if (kind !== 'person' && kind !== 'agent' && kind !== 'worker') return undefined;
  const refs: Record<string, PuniSecretRef> = {};
  for (const [name, entry] of Object.entries(secrets)) {
    const ref = readSecretRef(entry);
    if (ref === undefined) return undefined;
    refs[name] = ref;
  }
  let runContext: PuniServiceCallEnv['run'];
  if (run !== undefined) {
    if (!isRecord(run)) return undefined;
    const { runId, workflow, startedAt, definitionDigest, startCommit, subject } = run;
    const { state, task, attempt, executionKey } = run;
    if (typeof runId !== 'string' || typeof workflow !== 'string') return undefined;
    if (typeof startedAt !== 'string') return undefined;
    if (definitionDigest !== undefined && typeof definitionDigest !== 'string') return undefined;
    if (startCommit !== undefined && typeof startCommit !== 'string') return undefined;
    const readSubject = subject === undefined ? undefined : readRunSubject(subject);
    if (subject !== undefined && readSubject === undefined) return undefined;
    if (state !== undefined && typeof state !== 'string') return undefined;
    if (task !== undefined && typeof task !== 'string') return undefined;
    if (attempt !== undefined && typeof attempt !== 'number') return undefined;
    if (executionKey !== undefined && typeof executionKey !== 'string') return undefined;
    runContext = {
      runId,
      workflow,
      startedAt,
      definitionDigest,
      startCommit,
      subject: readSubject,
      state,
      task,
      attempt,
      executionKey,
    };
  }
  return {
    host: { id, platform, labels },
    workspace: { root },
    actor: { kind, id: actorId },
    secrets: refs,
    run: runContext,
  };
}

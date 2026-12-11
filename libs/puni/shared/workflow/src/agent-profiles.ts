import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniSandboxKind } from './contract';
import type { PuniSecretRef } from '@puni-monorepo/shared-service';
import {
  type PuniAgentAdapter,
  type PuniAgentAdapterEntry,
  type PuniAgentPermissions,
  type PuniAgentProfile,
  type PuniCredentialSource,
  defaultLimits,
  defaultPermissions,
  type PuniAgentEndpoint,
  type PuniRoundImpediment,
  isCloudName,
  isLoginName,
  isProfileHint,
  isProfileName,
  type PuniPermissionSetting,
  type PuniProfileChoice,
  type PuniProfileHint,
  type PuniProfileName,
  type PuniRoundLimits,
  type PuniToolPermissions,
} from './agent-port';
import { canonicalJson } from './graph-description';
import { sha256 } from './sha256';
import { describeCause } from '@puni-monorepo/shared-failures';

/** Read only as far as every profile needs: a profile's agent and model are read by its adapter when a round chooses it. */
export interface PuniProfilesFile {
  readonly sandbox: PuniSandboxKind;
  readonly profiles: Readonly<Record<string, unknown>>;
  readonly hints: Readonly<Record<string, PuniProfileName>>;
  readonly logins: Readonly<Record<string, { readonly roundsAtOnce: number }>>;
}

export const noProfiles: PuniProfilesFile = {
  sandbox: 'worktree',
  profiles: {},
  hints: {},
  logins: {},
};

export function namesOf(value: unknown): Record<string, PuniProfileName> | undefined {
  if (!isRecord(value)) return undefined;
  const names: Record<string, PuniProfileName> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isProfileName(entry)) return undefined;
    names[key] = entry;
  }
  return names;
}

export function readProfilesFile(value: unknown): PuniValueOrProblem<PuniProfilesFile> {
  if (value === undefined) return { value: noProfiles };
  if (!isRecord(value)) return { problem: 'the profiles file is not a JSON object' };
  const profiles = value['profiles'] ?? {};
  if (!isRecord(profiles)) return { problem: 'its profiles are not an object of profiles by name' };
  const hints = namesOf(value['hints'] ?? {});
  if (hints === undefined)
    return { problem: 'its hints are not an object of profile names by hint' };
  for (const [hint, name] of Object.entries(hints)) {
    if (!Object.hasOwn(profiles, name)) {
      return { problem: `its hint ${hint} maps to ${name}, which is not one of its profiles` };
    }
  }
  const logins = value['logins'] ?? {};
  if (!isRecord(logins)) return { problem: 'its logins are not an object of logins by name' };
  const readLogins: Record<string, { readonly roundsAtOnce: number }> = {};
  for (const [name, login] of Object.entries(logins)) {
    const roundsAtOnce = isRecord(login) ? (login['roundsAtOnce'] ?? 1) : undefined;
    if (
      typeof roundsAtOnce !== 'number' ||
      !Number.isSafeInteger(roundsAtOnce) ||
      roundsAtOnce < 1
    ) {
      return {
        problem: `its login ${name} does not run a whole number of rounds at once, 1 or more`,
      };
    }
    readLogins[name] = { roundsAtOnce };
  }
  const sandbox = value['sandbox'] ?? 'worktree';
  if (sandbox !== 'worktree' && sandbox !== 'workspace') {
    return { problem: 'its sandbox is not worktree or workspace' };
  }
  return {
    value: {
      sandbox,
      profiles,
      hints,
      logins: readLogins,
    },
  };
}

// The hint of rounds that run code to prove a claim: confined, and performed only by a profile mapped to it.
export const proveHint = 'prove';

/** By `hint`: the run's own mapping, then the host's `hints`; otherwise the run's profile, except for {@link proveHint}, which never falls back to a profile chosen for broader work and, unmapped, is a problem naming the hint. None for a run that chose none. */
export function profileNameFor(
  choice: PuniProfileChoice | undefined,
  hint: PuniProfileHint | undefined,
  hints: Readonly<Record<string, PuniProfileName>>,
): PuniValueOrProblem<PuniProfileName | undefined> {
  if (choice === undefined) return { value: undefined };
  if (hint !== undefined) {
    if (Object.hasOwn(choice.byHint, hint)) return { value: choice.byHint[hint] };
    if (Object.hasOwn(hints, hint)) return { value: hints[hint] };
  }
  if (hint === proveHint) {
    return {
      problem: `no profile is mapped to the hint ${hint}, which never falls back to the run's profile; map one with --profile-for ${hint}=NAME or the host's hints`,
    };
  }
  return { value: choice.profile };
}

function permissionOf(
  value: unknown,
  fallback: PuniPermissionSetting,
): PuniPermissionSetting | undefined {
  if (value === undefined) return fallback;
  return value === 'allowed' || value === 'forbidden' ? value : undefined;
}

function readPermissions(value: unknown): PuniValueOrProblem<PuniAgentPermissions> {
  if (value === undefined) return { value: defaultPermissions };
  if (!isRecord(value)) return { problem: 'its permissions are not an object' };
  const tools = value['tools'] ?? {};
  if (!isRecord(tools)) return { problem: 'its tool permissions are not an object' };
  const readTools: Partial<Record<keyof PuniToolPermissions, PuniPermissionSetting>> = {};
  for (const kind of ['read', 'edit', 'execute', 'fetch'] as const) {
    const permission = permissionOf(tools[kind], defaultPermissions.tools[kind]);
    if (permission === undefined)
      return { problem: `its tool permission ${kind} is not allowed or forbidden` };
    readTools[kind] = permission;
  }
  const actions: Partial<
    Record<'subscriptionLogin' | 'push' | 'pullRequest', PuniPermissionSetting>
  > = {};
  for (const action of ['subscriptionLogin', 'push', 'pullRequest'] as const) {
    const permission = permissionOf(value[action], defaultPermissions[action]);
    if (permission === undefined)
      return { problem: `its permission ${action} is not allowed or forbidden` };
    actions[action] = permission;
  }
  return {
    value: {
      subscriptionLogin: actions.subscriptionLogin ?? defaultPermissions.subscriptionLogin,
      push: actions.push ?? defaultPermissions.push,
      pullRequest: actions.pullRequest ?? defaultPermissions.pullRequest,
      tools: {
        read: readTools.read ?? defaultPermissions.tools.read,
        edit: readTools.edit ?? defaultPermissions.tools.edit,
        execute: readTools.execute ?? defaultPermissions.tools.execute,
        fetch: readTools.fetch ?? defaultPermissions.tools.fetch,
      },
    },
  };
}

function secretRefOf(value: unknown): PuniSecretRef | undefined {
  if (!isRecord(value)) return undefined;
  const { provider, path, field } = value;
  if (typeof provider !== 'string' || typeof path !== 'string') return undefined;
  if (field !== undefined && typeof field !== 'string') return undefined;
  return { provider, path, ...(field === undefined ? {} : { field }) };
}

function readCredential(value: unknown): PuniValueOrProblem<PuniCredentialSource> {
  if (value === undefined) return { value: { source: 'hostLogin' } };
  if (!isRecord(value)) return { problem: 'its credential is not an object' };
  const { source } = value;
  if (source === 'hostLogin') {
    const { login } = value;
    if (login === undefined) return { value: { source } };
    if (!isLoginName(login)) {
      return { problem: 'its credential names a login that is not a name' };
    }
    return { value: { source, login } };
  }
  if (source === 'secret') {
    const ref = secretRefOf(value['ref']);
    const { use } = value;
    if (ref === undefined)
      return { problem: 'its secret credential has no reference of a provider and path' };
    if (use !== 'apiKey' && use !== 'subscriptionToken' && use !== 'bearerToken') {
      return {
        problem: 'its secret credential is not used as apiKey, subscriptionToken or bearerToken',
      };
    }
    return { value: { source, ref, use } };
  }
  if (source === 'cloudIdentity') {
    const { cloud } = value;
    if (!isCloudName(cloud)) return { problem: 'its cloud identity names no cloud' };
    return { value: { source, cloud } };
  }
  return { problem: 'its credential source is not hostLogin, secret or cloudIdentity' };
}

function readEndpoint(value: unknown): PuniValueOrProblem<PuniAgentEndpoint> {
  if (value === undefined) return { value: { kind: 'vendor' } };
  if (!isRecord(value)) return { problem: 'its endpoint is not an object' };
  if (value['kind'] === 'vendor') return { value: { kind: 'vendor' } };
  const { baseUrl } = value;
  if (value['kind'] === 'gateway' && typeof baseUrl === 'string' && URL.canParse(baseUrl)) {
    return { value: { kind: 'gateway', baseUrl } };
  }
  return { problem: 'its endpoint is not the vendor, or a gateway at a base URL' };
}

function readLimits(value: unknown): PuniValueOrProblem<PuniRoundLimits> {
  if (value === undefined) return { value: defaultLimits };
  if (!isRecord(value)) return { problem: 'its limits are not an object' };
  const refusals = value['refusals'] ?? defaultLimits.refusals;
  const roundTimeoutMs = value['roundTimeoutMs'] ?? defaultLimits.roundTimeoutMs;
  if (typeof refusals !== 'number' || !Number.isSafeInteger(refusals) || refusals < 1) {
    return { problem: 'its refusals limit is not a whole number, 1 or more' };
  }
  if (
    typeof roundTimeoutMs !== 'number' ||
    !Number.isSafeInteger(roundTimeoutMs) ||
    roundTimeoutMs < 1
  ) {
    return { problem: 'its round timeout is not a whole number of milliseconds' };
  }
  return { value: { refusals, roundTimeoutMs } };
}

export interface PuniResolvedProfile {
  readonly profile: PuniAgentProfile;
  readonly adapter: PuniAgentAdapter;
  readonly digest: string;
}

export async function resolveProfile(
  name: PuniProfileName,
  file: PuniProfilesFile,
  adapters: readonly PuniAgentAdapterEntry[],
  task: string,
): Promise<{ readonly resolved: PuniResolvedProfile } | { readonly blocked: PuniRoundImpediment }> {
  const refuse = (problem: string) => ({
    blocked: { kind: 'profile', task, problem: `the profile ${name} ${problem}` } as const,
  });
  if (!Object.hasOwn(file.profiles, name)) return refuse('is not one the host names');
  const raw = file.profiles[name];
  if (!isRecord(raw) || !isRecord(raw['agent'])) return refuse('names no agent');
  const { strategy, agent } = raw['agent'];
  if (typeof strategy !== 'string' || typeof agent !== 'string') {
    return refuse('names no strategy and agent');
  }
  const entry = adapters.find(
    (candidate) => candidate.strategy === strategy && candidate.agent === agent,
  );
  if (entry === undefined) return { blocked: { kind: 'adapter', strategy, agent } };
  let adapter: PuniAgentAdapter;
  try {
    adapter = await entry.load();
  } catch (cause) {
    return { blocked: { kind: 'adapter', strategy, agent, problem: describeCause(cause) } };
  }
  const spec = adapter.readSpec(raw['agent']);
  if (spec.problem !== undefined) return refuse(spec.problem);
  const model = adapter.readModel(raw['model']);
  if (model.problem !== undefined) return refuse(model.problem);
  const credential = readCredential(raw['credential']);
  if (credential.problem !== undefined) return refuse(credential.problem);
  const endpoint = readEndpoint(raw['endpoint']);
  if (endpoint.problem !== undefined) return refuse(endpoint.problem);
  const permissions = readPermissions(raw['permissions']);
  if (permissions.problem !== undefined) return refuse(permissions.problem);
  const tools = adapter.readPermissions(permissions.value.tools);
  if (tools.problem !== undefined) return refuse(tools.problem);
  const limits = readLimits(raw['limits']);
  if (limits.problem !== undefined) return refuse(limits.problem);
  const profile: PuniAgentProfile = {
    name,
    agent: spec.value,
    model: model.value,
    credential: credential.value,
    endpoint: endpoint.value,
    permissions: { ...permissions.value, tools: tools.value },
    limits: limits.value,
  };
  return { resolved: { profile, adapter, digest: sha256(canonicalJson(profile)) } };
}

/** None for a run that hands its tasks out, or a profile that does not say: whoever steps the run names the agent then. */
export function labelsOfAgent(
  choice: PuniProfileChoice | undefined,
  { profiles, hints }: PuniProfilesFile,
): Readonly<Record<string, string>> {
  const hint: unknown = 'propose';
  const name = profileNameFor(choice, isProfileHint(hint) ? hint : undefined, hints).value;
  const profile = name === undefined ? undefined : profiles[name];
  if (!isRecord(profile) || !isRecord(profile['agent']) || !isRecord(profile['model'])) return {};
  const { agent } = profile['agent'];
  const { model, effort } = profile['model'];
  if (typeof agent !== 'string' || typeof model !== 'string') return {};
  // A label left by another agent would say too much.
  return { harness: agent, model, effort: typeof effort === 'string' ? effort : '' };
}

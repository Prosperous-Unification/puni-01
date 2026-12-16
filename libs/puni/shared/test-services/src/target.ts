import { type } from 'arktype';
import type { PuniHostConfiguration } from './contract';
import {
  PuniServiceTargetNameRefused,
  PuniServiceTargetsRefused,
  PuniServiceTargetUnknown,
} from './failures';

/** A target name is used unencoded in a state file's name and a container's: safe in both. */
export const targetNamePattern = /^[a-z][a-z0-9-]{0,23}$/u;

/** This machine: always a target, and the one used when the host file names no default. */
export const localTarget = 'local';

const configurationName = 'test-services';
const hostFile = `${configurationName}.json in the puni config directory`;

/** Where shared test services run: this machine, or a Docker host reached by an SSH alias. */
export type PuniServiceTarget =
  | { readonly kind: 'local'; readonly name: typeof localTarget }
  | { readonly kind: 'remote'; readonly name: string; readonly sshAlias: string };

/** Every target of this host, and the one used when none is asked for. */
export interface PuniServiceTargets {
  readonly targets: ReadonlyMap<string, PuniServiceTarget>;
  readonly defaultTarget: PuniServiceTarget;
}

const local: PuniServiceTarget = { kind: 'local', name: localTarget };

// An alias from the owner's SSH configuration and nothing else: no user, host or port of its own.
// It may not start with `-`, so ssh never reads it as an option.
const remote = type({
  '+': 'reject',
  ssh: type(/^\w[\w.-]*$/u).describe('an SSH alias from your SSH configuration'),
});
const hostTargets = type({
  '+': 'reject',
  'default?': 'string',
  'targets?': type({ '[string]': remote }),
});

const patternText = targetNamePattern.source;

const unsafeNameProblem = (what: string, name: string): string =>
  `${what} ${JSON.stringify(name)} is not a name matching ${patternText}`;

function remoteNameProblem(name: string): string | undefined {
  if (!targetNamePattern.test(name)) return unsafeNameProblem('the target', name);
  if (name === localTarget) {
    return `a remote may not be named ${localTarget}, which is this machine; name it to match ${patternText} and not be ${localTarget}`;
  }
  return undefined;
}

function refuseTargets(problems: readonly string[]): never {
  throw new PuniServiceTargetsRefused({ details: { path: hostFile, problems } });
}

/** The default the host file names, or a problem that names it and what is wrong with it. */
function defaultTargetOf(
  named: string,
  targets: ReadonlyMap<string, PuniServiceTarget>,
): PuniServiceTarget | string {
  if (!targetNamePattern.test(named)) return unsafeNameProblem('its default', named);
  return targets.get(named) ?? `its default ${JSON.stringify(named)} is not one of its targets`;
}

/**
 * The targets the host file test-services.json names, read through `configuration`. No file is
 * the expected case of a host with no remote: only {@link localTarget}, which is the default.
 */
export async function readServiceTargets(
  configuration: PuniHostConfiguration,
): Promise<PuniServiceTargets> {
  const read: unknown = await configuration.read(configurationName);
  const targets = new Map<string, PuniServiceTarget>([[localTarget, local]]);
  if (read === undefined) return { targets, defaultTarget: local };
  const parsed = hostTargets(read);
  if (parsed instanceof type.errors) {
    refuseTargets(
      [...parsed].map(({ propString, message }) =>
        propString === '' ? message : `${propString} ${message}`,
      ),
    );
  }
  const problems: string[] = [];
  for (const [name, { ssh }] of Object.entries(parsed.targets ?? {})) {
    const problem = remoteNameProblem(name);
    if (problem === undefined) targets.set(name, { kind: 'remote', name, sshAlias: ssh });
    else problems.push(problem);
  }
  const defaultTarget = defaultTargetOf(parsed.default ?? localTarget, targets);
  if (typeof defaultTarget === 'string') problems.push(defaultTarget);
  if (problems.length > 0 || typeof defaultTarget === 'string') refuseTargets(problems);
  return { targets, defaultTarget };
}

/** `name`, refused naming {@link targetNamePattern} when it is not safe in a file or container name. */
export function requireTargetName(name: string): string {
  if (!targetNamePattern.test(name)) {
    throw new PuniServiceTargetNameRefused({ details: { name, pattern: patternText } });
  }
  return name;
}

/** The target named by `requested`, as `--target` gives it, or the default when none is. */
export function serviceTargetOf(
  { targets, defaultTarget }: PuniServiceTargets,
  requested?: string,
): PuniServiceTarget {
  if (requested === undefined) return defaultTarget;
  const target = targets.get(requireTargetName(requested));
  if (target === undefined) {
    throw new PuniServiceTargetUnknown({ details: { path: hostFile, target: requested } });
  }
  return target;
}

import { type } from 'arktype';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from './contract';
import { PuniServiceStateUnreadable } from './failures';
import type { PuniServicesNamespace } from './services';
import { requireTargetName } from './target';

const port = type('1 <= number.integer <= 65535');
const startedService = type({
  '+': 'reject',
  /** The image, pinned by its digest, the service was started from. */
  pin: 'string > 0',
  /** Its port on the target's host. */
  port,
  /** For a remote target: the local end of its SSH forward and the process that holds it. */
  'forward?': type({ '+': 'reject', port, owner: 'string > 0' }),
});
const targetState = type({
  '+': 'reject',
  target: 'string > 0',
  credentials: type({
    '+': 'reject',
    keycloakAdminPassword: 'string > 0',
    postgresPassword: 'string > 0',
  }),
  services: type({ '+': 'reject', 'postgres?': startedService, 'keycloak?': startedService }),
});

/**
 * What is known of one target's shared servers, in its owner-only state file. Leases are not in
 * it: taking or releasing one changes no state file and takes no lock.
 */
export type PuniTargetState = typeof targetState.infer;

/** The state file of `target`: test-services-<target>.json in the namespace's state directory. */
export const statePathOf = ({ stateDirectory }: PuniServicesNamespace, target: string): string =>
  `${stateDirectory}/test-services-${requireTargetName(target)}.json`;

/** The lock of `target`, beside its state, held by whatever changes the target. */
export const lockPathOf = ({ stateDirectory }: PuniServicesNamespace, target: string): string =>
  `${stateDirectory}/test-services-${requireTargetName(target)}.lock`;

const ownerOnlyDirectory = 0o700;
const ownerOnlyFile = 0o600;

/** Makes the namespace's state directory, owner-only, if it is not there; a lock needs it first. */
export function makeStateDirectory(
  files: Pick<PuniFileSystem, 'makeDirectory'>,
  { stateDirectory }: PuniServicesNamespace,
): void {
  files.makeDirectory(stateDirectory, ownerOnlyDirectory);
}

function parseState(path: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new PuniServiceStateUnreadable({
      details: { path, problems: [`it is not JSON: ${describeCause(cause)}`] },
      cause,
    });
  }
}

/** The state of `target`; none is the expected case of a target with nothing started. */
export function readTargetState(
  files: Pick<PuniFileSystem, 'exists' | 'readText'>,
  namespace: PuniServicesNamespace,
  target: string,
): PuniTargetState | undefined {
  const path = statePathOf(namespace, target);
  if (!files.exists(path)) return undefined;
  const state = targetState(parseState(path, files.readText(path)));
  if (state instanceof type.errors) {
    const problems = [...state].map(({ propString, message }) =>
      propString === '' ? message : `${propString} ${message}`,
    );
    throw new PuniServiceStateUnreadable({ details: { path, problems } });
  }
  if (state.target !== target) {
    const problems = [`it is the state of ${JSON.stringify(state.target)}`];
    throw new PuniServiceStateUnreadable({ details: { path, problems } });
  }
  return state;
}

/**
 * Replaces the state of `state.target` at once, owner-only, as it holds the credentials; the
 * caller holds the target's lock.
 */
export function writeTargetState(
  files: Pick<PuniFileSystem, 'makeDirectory' | 'write'>,
  namespace: PuniServicesNamespace,
  state: PuniTargetState,
): void {
  makeStateDirectory(files, namespace);
  // eslint-disable-next-line puni/scrubbed-writes -- the owner-only state is the generated credentials' home and holds no failure text
  const text = `${JSON.stringify(state, undefined, 2)}\n`;
  files.write(statePathOf(namespace, state.target), text, ownerOnlyFile);
}

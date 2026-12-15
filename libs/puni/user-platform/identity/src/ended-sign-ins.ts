import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type {
  PuniLockPort,
  PuniSignInCounter,
  PuniSignInsEnd,
  PuniTransactionRunner,
  PuniWaysInRepository,
} from '@puni-monorepo/user-platform-ports';

/** Whose request it is, and the sign-in counter as the request found it, if it read it. */
export interface PuniRequestOfPerson {
  readonly person: string;
  readonly signInNumber: number | undefined;
}

export interface PuniEndedSignInPorts {
  readonly locks: PuniLockPort;
  readonly signInCounter: Pick<PuniSignInCounter, 'endedOf'>;
}

export interface PuniWrittenWayInPorts extends PuniEndedSignInPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly waysIn: Pick<PuniWaysInRepository, 'remove'>;
}

/**
 * Why a request may not let its person in or add a way in: no number read, or sign-ins ended since.
 * Takes the person's lock in the running transaction, so an end under way commits first.
 */
export async function endedSignInRefusal(
  { locks, signInCounter }: PuniEndedSignInPorts,
  { person, signInNumber }: PuniRequestOfPerson,
): Promise<PuniNamedErrorBody | undefined> {
  await locks.lock(`person:${person}`);
  const ended = await signInCounter.endedOf(person);
  if (signInNumber !== undefined && ended !== undefined && ended <= signInNumber) return undefined;
  return {
    error: 'sign-in-ended',
    error_description: "the account's earlier sign-ins ended while this one ran: sign in again",
  };
}

/** Removes a session or an account that a refused request has already written, and returns why. */
export function removeIfEnded(
  ports: PuniWrittenWayInPorts,
  request: PuniRequestOfPerson,
  written: { readonly kind: 'sessions' | 'accounts'; readonly id: string },
): Promise<PuniNamedErrorBody | undefined> {
  return ports.transactionRunner.run(async () => {
    const refusal = await endedSignInRefusal(ports, request);
    if (refusal !== undefined) await ports.waysIn.remove(written.kind, [written.id]);
    return refusal;
  });
}

/**
 * Ends a person's earlier sign-ins: raises the counter, writes its number on the person,
 * `removeWaysIn` removes what they lose, then their open link intents (last: a link spending one
 * holds it until it writes its account). Counter last among locks: caller holds the rest and the
 * transaction. Returns the new number, or nothing if not `among` the meant (caller rolls back).
 */
export async function endSignIns(
  {
    signInCounter,
    waysIn,
  }: {
    readonly signInCounter: Pick<PuniSignInCounter, 'raise' | 'recordEnd'>;
    readonly waysIn: Pick<PuniWaysInRepository, 'removeLinkIntentsOf'>;
  },
  { person, among, marksVerified }: Omit<PuniSignInsEnd, 'signInNumber'>,
  removeWaysIn: () => Promise<void>,
): Promise<number | undefined> {
  const signInNumber = await signInCounter.raise();
  const recording = await signInCounter.recordEnd({ person, signInNumber, among, marksVerified });
  if (recording === 'unmatched') return undefined;
  await removeWaysIn();
  await waysIn.removeLinkIntentsOf(person);
  return signInNumber;
}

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
 * Why a request may not let its person in, or add a way in: it read no number, or their sign-ins
 * were ended since. The lock of the person, which it takes in the running transaction, has an end
 * under way commit first.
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
 * Ends every sign-in of a person that began before: raises the counter, writes its number on the
 * person, has `removeWaysIn` remove what they are to lose, and then removes their open link intents.
 * The intents go last, since a link that spends one holds it until it has written its account.
 *
 * The counter is the last lock, so the caller holds every other and the transaction. Returns the new
 * number, or nothing where the person is not `among` those meant, and the caller then rolls back.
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

import { dueGraceReminderOf, feedPruneBeforeOf } from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniDomainClaimRepository,
  PuniEmailMessage,
  PuniEmailSender,
  PuniEventFeed,
  PuniLinkedMethodRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
  PuniRolloutSettingRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { type PuniDomainPorts, type PuniRecheckOutcome, recheckDomain } from './domains';
import { PuniDomainChecksFailed, PuniGraceRemindersFailed } from './failures';

export interface PuniDailyJobPorts extends PuniDomainPorts {
  readonly domainClaims: PuniDomainPorts['domainClaims'] &
    Pick<PuniDomainClaimRepository, 'verifiedClaims'>;
  readonly logFailure: (what: string, cause: unknown) => void;
}

/** A failed lookup starts no lapse clock; the rest are checked, then the job fails naming it. */
export async function checkVerifiedDomains(
  ports: PuniDailyJobPorts,
): Promise<Readonly<Record<PuniRecheckOutcome, number>>> {
  const counts = { found: 0, missing: 0, lapsed: 0, changed: 0 };
  const failed: string[] = [];
  for (const claim of await ports.domainClaims.verifiedClaims()) {
    try {
      counts[await recheckDomain(ports, claim)] += 1;
    } catch (cause) {
      ports.logFailure(`the verified domain ${claim.domain} cannot be checked`, cause);
      failed.push(claim.domain);
    }
  }
  if (failed.length > 0) throw new PuniDomainChecksFailed({ details: { domains: failed } });
  return counts;
}

export interface PuniGraceReminderPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly rolloutSettings: Pick<
    PuniRolloutSettingRepository,
    'byOrganization' | 'listWithGraceDates'
  >;
  readonly memberships: Pick<PuniMembershipRepository, 'ofOrganization'>;
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly linkedMethods: Pick<PuniLinkedMethodRepository, 'ofPerson'>;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'idsOfOrganization'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'byId' | 'addActivity' | 'hasActivity'>;
  readonly emailSender: PuniEmailSender;
  /** Where a member signs in, and is asked to link. */
  readonly signInAddress: string;
  readonly logFailure: (what: string, cause: unknown) => void;
}

const reminderAction = 'rollout.grace-reminder';

async function unlinkedAddressesOf(ports: PuniGraceReminderPorts, organization: string) {
  const connections = await ports.ssoConnections.idsOfOrganization(organization);
  const addresses: string[] = [];
  for (const { person } of await ports.memberships.ofOrganization(organization)) {
    const methods = await ports.linkedMethods.ofPerson(person);
    if (methods.some(({ provider }) => connections.includes(provider))) continue;
    const email = (await ports.people.byId(person))?.email;
    if (email !== undefined) addresses.push(email);
  }
  return addresses;
}

/**
 * The mails of the reminder that is due, once its log row is written. Under organization:<id>, taken
 * before the rollout is read, so that of two jobs at once the second finds the row of the first.
 */
async function writeDueReminder(
  ports: PuniGraceReminderPorts,
  organization: string,
): Promise<readonly PuniEmailMessage[]> {
  await ports.locks.lock(`organization:${organization}`);
  const rollout = await ports.rolloutSettings.byOrganization(organization);
  if (rollout?.state !== 'available' || rollout.graceDate === undefined) return [];
  const now = ports.clock.now();
  const days = dueGraceReminderOf(rollout.graceDate, now);
  if (days === undefined) return [];
  const graceDate = rollout.graceDate.toISOString();
  const target = `grace-date:${graceDate}:${String(days)}`;
  const key = { organization, action: reminderAction, target };
  if (await ports.organizations.hasActivity(key)) return [];
  const addresses = await unlinkedAddressesOf(ports, organization);
  if (addresses.length === 0) return [];
  await ports.organizations.addActivity({
    ...key,
    actor: { kind: 'system' },
    summary: `reminded ${String(addresses.length)} members without a linked identity of the grace date, ${String(days)} days before it`,
    at: now,
  });
  const name = (await ports.organizations.byId(organization))?.name ?? organization;
  return addresses.map((to) => ({
    to,
    subject: `Link your sign-in to ${name}'s identity provider`,
    text: `${name} asks you to sign in through its identity provider by ${graceDate}. Sign in at ${ports.signInAddress} and link your identity there when it asks.`,
  }));
}

/** Each organization's due reminder goes once, its mails after the commit of its log row. */
export async function sendGraceReminders(ports: PuniGraceReminderPorts): Promise<number> {
  let sent = 0;
  const failed: string[] = [];
  for (const { organization } of await ports.rolloutSettings.listWithGraceDates()) {
    try {
      const messages = await ports.transactionRunner.run(() =>
        writeDueReminder(ports, organization),
      );
      for (const message of messages) await ports.emailSender.send(message);
      sent += messages.length;
    } catch (cause) {
      ports.logFailure(`the grace reminder of the organization ${organization} failed`, cause);
      failed.push(organization);
    }
  }
  if (failed.length > 0) throw new PuniGraceRemindersFailed({ details: { organizations: failed } });
  return sent;
}

/** Prunes the feed's events older than it keeps, so a resume from before them is resume-too-old. */
export function pruneFeedEvents(ports: {
  readonly clock: PuniClock;
  readonly eventFeed: Pick<PuniEventFeed, 'prune'>;
}): Promise<void> {
  return ports.eventFeed.prune(feedPruneBeforeOf(ports.clock.now()));
}

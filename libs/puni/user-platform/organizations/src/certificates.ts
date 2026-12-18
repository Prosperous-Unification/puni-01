import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  certificateStatusOf,
  certificateWarningDays,
  connectionCertificateStatusOf,
  dueCertificateWarningOf,
  mayManageSso,
  type PuniCertificateStatus,
  type PuniConnectionCertificateStatus,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniCertificateFacts,
  PuniCertificateReader,
  PuniClock,
  PuniEmailMessage,
  PuniEmailSender,
  PuniIdpCertificate,
  PuniIdpCertificateRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { PuniCertificateWarningsFailed } from './failures';

/** Of each signing certificate, its fingerprint and end; a refusal names the first unreadable one. */
export function readCertificates(
  { certificateReader }: { readonly certificateReader: PuniCertificateReader },
  signingCertificates: readonly string[],
): PuniValueOrProblem<readonly PuniCertificateFacts[]> {
  const facts: PuniCertificateFacts[] = [];
  for (const [index, certificate] of signingCertificates.entries()) {
    const read = certificateReader.factsOf(certificate);
    if (read === undefined) {
      return { problem: `signing certificate ${String(index + 1)} is no X.509 certificate` };
    }
    facts.push(read);
  }
  return { value: facts };
}

export interface PuniCertificateStatusPorts {
  readonly clock: PuniClock;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'idsOfOrganization'>;
  readonly idpCertificates: Pick<PuniIdpCertificateRepository, 'ofConnection'>;
}

interface PuniConnectionCertificates {
  readonly connection: string;
  readonly status: PuniConnectionCertificateStatus;
  readonly certificates: readonly (PuniCertificateFacts & {
    readonly status: PuniCertificateStatus;
  })[];
}

function refuse(error: string, description: string) {
  return { refusal: { error, error_description: description } };
}

export async function connectionCertificatesShownTo(
  ports: PuniCertificateStatusPorts,
  {
    organization,
    person,
    connection,
  }: { readonly organization: string; readonly person: string; readonly connection: string },
): Promise<
  { readonly certificates: PuniConnectionCertificates } | { readonly refusal: PuniNamedErrorBody }
> {
  if (!mayManageSso((await ports.memberships.byKey({ organization, person }))?.role)) {
    return refuse('not-permitted', 'your role in the organization does not permit this');
  }
  if (!(await ports.ssoConnections.idsOfOrganization(organization)).includes(connection)) {
    return refuse('sso-connection-not-found', 'the organization has no such connection');
  }
  const now = ports.clock.now();
  const certificates = (await ports.idpCertificates.ofConnection(connection)).map(
    ({ fingerprint, notAfter }) => ({
      fingerprint,
      notAfter,
      status: certificateStatusOf(notAfter, now),
    }),
  );
  const status = connectionCertificateStatusOf(certificates.map((each) => each.status));
  return { certificates: { connection, status, certificates } };
}

export interface PuniCertificateWarningPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly idpCertificates: Pick<PuniIdpCertificateRepository, 'endingBy' | 'ofConnection'>;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId' | 'idsOfOrganization'>;
  readonly memberships: Pick<PuniMembershipRepository, 'ofOrganization'>;
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'byId' | 'addActivity' | 'hasActivity'>;
  readonly emailSender: PuniEmailSender;
  readonly logFailure: (what: string, cause: unknown) => void;
}

const warningAction = 'sso-connection.certificate-warning';
const dayMs = 86_400_000;

async function adminAddressesOf(ports: PuniCertificateWarningPorts, organization: string) {
  const addresses: string[] = [];
  for (const { person, role } of await ports.memberships.ofOrganization(organization)) {
    if (role === 'member') continue;
    const email = (await ports.people.byId(person))?.email;
    if (email !== undefined) addresses.push(email);
  }
  return addresses;
}

/** The warnings due in the organization, each written once to its log under organization:<id>. */
async function writeDueWarnings(ports: PuniCertificateWarningPorts, organization: string) {
  await ports.locks.lock(`organization:${organization}`);
  const now = ports.clock.now();
  const due: (PuniIdpCertificate & { readonly days: number })[] = [];
  for (const connection of await ports.ssoConnections.idsOfOrganization(organization)) {
    for (const certificate of await ports.idpCertificates.ofConnection(connection)) {
      const days = dueCertificateWarningOf(certificate.notAfter, now);
      if (days === undefined) continue;
      const target = `certificate:${connection}:${certificate.fingerprint}:${String(days)}`;
      const key = { organization, action: warningAction, target };
      if (await ports.organizations.hasActivity(key)) continue;
      await ports.organizations.addActivity({
        ...key,
        actor: { kind: 'system' },
        summary: `the signing certificate ${certificate.fingerprint} of the SSO connection ${connection} ends on ${certificate.notAfter.toISOString()}, warned ${String(days)} days before`,
        at: now,
      });
      due.push({ ...certificate, days });
    }
  }
  if (due.length === 0) return { warnings: 0, messages: [] };
  const name = (await ports.organizations.byId(organization))?.name ?? organization;
  const messages: PuniEmailMessage[] = [];
  for (const to of await adminAddressesOf(ports, organization)) {
    for (const { connection, fingerprint, notAfter } of due) {
      messages.push({
        to,
        subject: `A signing certificate of ${name}'s identity provider ends on ${notAfter.toISOString().slice(0, 10)}`,
        text: `The SAML signing certificate ${fingerprint} of the SSO connection ${connection} ends on ${notAfter.toISOString()}. Nobody signs in through the connection once it has ended: update the connection with the identity provider's new metadata before then, and remove the old certificate once the provider signs with the new one.`,
      });
    }
  }
  return { warnings: due.length, messages };
}

/**
 * Warns an organization's owners and admins by email, and its activity log, at 30, 14, 7 and 1 days
 * before a SAML signing certificate of its connections ends; a job that missed a day warns late,
 * and an ended certificate gets no warning but shows its connection failing. Each organization's
 * warnings are written once under its lock, organization:<id>, taken before their rows are looked
 * for, so of two jobs at once the second finds the rows of the first; the mails go after the
 * commit. Returns how many warnings it wrote; one organization that fails is logged, the others are
 * warned, and the job then fails naming it.
 */
export async function warnExpiringCertificates(
  ports: PuniCertificateWarningPorts,
): Promise<number> {
  const furthest = (certificateWarningDays[0] ?? 0) * dayMs;
  const ending = await ports.idpCertificates.endingBy(
    new Date(ports.clock.now().getTime() + furthest),
  );
  const organizations = new Set<string>();
  for (const { connection } of ending) {
    const found = await ports.ssoConnections.byId(connection);
    if (found !== undefined) organizations.add(found.organization);
  }
  let warned = 0;
  const failed: string[] = [];
  for (const organization of organizations) {
    try {
      const { warnings, messages } = await ports.transactionRunner.run(() =>
        writeDueWarnings(ports, organization),
      );
      for (const message of messages) await ports.emailSender.send(message);
      warned += warnings;
    } catch (cause) {
      ports.logFailure(
        `the certificate warnings of the organization ${organization} failed`,
        cause,
      );
      failed.push(organization);
    }
  }
  if (failed.length > 0) {
    throw new PuniCertificateWarningsFailed({ details: { organizations: failed } });
  }
  return warned;
}

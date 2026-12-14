import { oauthDeviceAuthorization, oauthProvider } from '@better-auth/oauth-provider';
import { passkey } from '@better-auth/passkey';
import { scim } from '@better-auth/scim';
import { sso } from '@better-auth/sso';
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth';
import { jwt, organization } from 'better-auth/plugins';

const text = { type: 'string' } as const;
const optionalText = { type: 'string', required: false } as const;
const indexedText = { type: 'string', index: true } as const;
const uniqueText = { type: 'string', unique: true } as const;
const texts = { type: 'string[]' } as const;
const count = { type: 'number' } as const;
/** What an event feed counts, which outgrows PostgreSQL's integer. */
const position = { type: 'number', bigint: true } as const;
const time = { type: 'date' } as const;
const optionalTime = { type: 'date', required: false } as const;

/** Settings go with their organization; a domain it held verified is so free for another to prove. */
const ofOrganization = {
  type: 'string',
  references: { model: 'organization', field: 'id', onDelete: 'cascade' },
} as const;

/**
 * Auth's own tables, and what it adds to better-auth's: the one place that declares what auth
 * stores. The generator makes both dialects' tables from it, `unique` indexes included; those over
 * a nullable column or only some rows are in `conditionalUniqueIndexes`.
 *
 * Names are the domain's and the ports': `person`, `organization`, `session`, `agent` and
 * `connection` hold ids. Only an organization's settings reference its row. Every other row may
 * outlive what it names, as a grant its session and a device extension its spent code.
 */
export const userPlatformSchema = {
  id: 'puni-user-platform',
  schema: {
    session: {
      fields: {
        ssoConnection: { ...optionalText, input: false },
        signInMethod: { ...optionalText, input: false },
        signInProviderId: { ...optionalText, input: false },
        signInAccountId: { ...optionalText, input: false },
        reauthenticatedAt: { ...optionalTime, input: false },
      },
    },
    user: {
      fields: {
        /** The sign-in counter's value when the person's sign-ins were last ended. */
        signInsEnded: { ...count, defaultValue: 0, input: false },
      },
    },
    account: {
      fields: {},
      indexes: [{ fields: ['providerId', 'accountId'], unique: true }],
    },
    organization: {
      fields: { dcrAllowed: { type: 'boolean', defaultValue: true, input: false } },
    },
    member: {
      fields: {},
      indexes: [{ fields: ['organizationId', 'userId'], unique: true }],
    },
    ssoProvider: {
      fields: {
        externalIdClaim: { ...optionalText, input: false },
        scimConnection: { ...optionalText, input: false },
      },
    },

    /** The row with the id `key` is the lock of that key. */
    lock_row: { fields: {} },
    principal: { fields: { kind: text } },
    agent: {
      fields: {
        name: text,
        organization: text,
        owner: { ...optionalText, index: true },
        blueprint: optionalText,
        /** With `implicitClient`, the person and client an implicit agent stands for. */
        implicitPerson: optionalText,
        implicitClient: optionalText,
      },
    },
    grant: {
      fields: {
        kind: text,
        organization: indexedText,
        person: indexedText,
        session: { ...optionalText, index: true },
        agent: { ...optionalText, index: true },
        client: optionalText,
        ssoConnection: optionalText,
        scopes: texts,
        targets: texts,
        audience: text,
        parent: { ...optionalText, index: true },
        depth: count,
        authorizedBy: optionalText,
        asThemself: { type: 'boolean' },
        consentReference: optionalText,
        version: count,
        expiresAt: time,
        idleUntil: time,
        state: { type: ['active', 'revoked'] },
        createdAt: time,
        lastUsedAt: optionalTime,
      },
    },
    refresh_family: {
      fields: {
        grant: indexedText,
        /** Absent for a bearer family. */
        keyThumbprint: optionalText,
        /** Absent for a family that began with no authorization code. */
        codeHash: { ...optionalText, index: true },
        state: { type: ['active', 'revoked'] },
      },
    },
    refresh_token: {
      fields: { family: indexedText, hash: uniqueText, spentAt: optionalTime, expiresAt: time },
    },
    organization_domain: {
      fields: {
        organization: ofOrganization,
        domain: text,
        challenge: text,
        state: { type: ['pending', 'verified', 'lapsed'] },
        missingSince: optionalTime,
        /** The one connection an address at the domain is sent to. */
        discoveryConnection: optionalText,
      },
      indexes: [{ fields: ['organization', 'domain'], unique: true }],
    },
    join_policy: {
      fields: {
        organization: ofOrganization,
        domain: text,
        mode: { type: ['invite-only', 'request-to-join', 'automatic'] },
        defaultRole: optionalText,
      },
      indexes: [{ fields: ['organization', 'domain'], unique: true }],
    },
    join_request: {
      fields: {
        organization: { ...ofOrganization, index: true },
        person: text,
        state: { type: ['open', 'approved', 'refused'] },
        decidedBy: optionalText,
        decidedAt: optionalTime,
      },
    },
    consent_choice: {
      fields: {
        person: text,
        client: text,
        session: indexedText,
        requestDigest: indexedText,
        organization: text,
        /** Absent, with the next, where the implicit agent is chosen. */
        agent: optionalText,
        newAgentName: optionalText,
        asThemself: { type: 'boolean' },
        scopes: texts,
        targets: texts,
        lifetimeSeconds: count,
        state: { type: ['pending', 'used'] },
        expiresAt: time,
      },
    },
    link_intent: {
      fields: {
        person: indexedText,
        /** Absent for a link-only sign-in. */
        session: optionalText,
        connection: text,
        oauthState: { ...optionalText, index: true },
        authnRequestId: { ...optionalText, index: true },
        createdAt: time,
        expiresAt: time,
      },
    },
    device_extension: {
      fields: {
        deviceCode: uniqueText,
        agent: optionalText,
        newAgentName: optionalText,
        organization: optionalText,
        scopes: texts,
        targets: texts,
        lifetimeSeconds: count,
        /** As the device claims it. */
        hostName: optionalText,
        dpopJkt: optionalText,
        approvingSession: optionalText,
      },
    },
    dpop_proof: {
      fields: { keyThumbprint: text, proofId: text, expiresAt: { ...time, index: true } },
      indexes: [{ fields: ['keyThumbprint', 'proofId'], unique: true }],
    },
    rollout: {
      fields: {
        organization: { ...ofOrganization, unique: true },
        state: { type: ['off', 'available', 'enforced'], defaultValue: 'off' },
        graceDate: optionalTime,
        /** With the next two, the SSO sign-in that made SSO available. */
        openingAdmin: optionalText,
        openingConnection: optionalText,
        openingSignInAt: optionalTime,
      },
    },
    link_prompt: {
      fields: { organization: ofOrganization, person: text, postponedAt: time },
      indexes: [{ fields: ['organization', 'person'], unique: true }],
    },
    recovery: {
      fields: {
        organization: { ...ofOrganization, index: true },
        owner: text,
        session: text,
        openedAt: time,
        endsAt: time,
      },
    },
    session_policy: {
      fields: {
        organization: { ...ofOrganization, unique: true },
        lifetimeSeconds: count,
        idleTimeoutSeconds: count,
      },
    },
    idp_certificate: {
      fields: { connection: text, fingerprint: text, notAfter: time },
      indexes: [{ fields: ['connection', 'fingerprint'], unique: true }],
    },
    activity_log: {
      fields: {
        organization: text,
        actorKind: text,
        /** Absent where the system acted. */
        actorId: optionalText,
        session: optionalText,
        action: text,
        target: text,
        summary: text,
        at: time,
      },
      indexes: [{ fields: ['organization', 'at'] }],
    },
    rate_counter: {
      fields: { keyHash: text, windowStart: time, count },
      indexes: [{ fields: ['keyHash', 'windowStart'], unique: true }],
    },
    /** One row, which `signInsEnded` of a user is compared with. */
    sign_in_counter: { fields: { value: count } },
    event: {
      fields: {
        topic: text,
        sequence: position,
        cursor: { ...position, unique: true },
        kind: text,
        payload: { type: 'json' },
        at: { ...time, index: true },
      },
      indexes: [{ fields: ['topic', 'sequence'], unique: true }],
    },
    /** Where each topic stands, which its events cannot tell once they are pruned. */
    feed_topic: {
      fields: {
        topic: uniqueText,
        lastSequence: position,
        lastPrunedSequence: { ...position, defaultValue: 0 },
      },
    },
    /** One row: where all topics together stand. */
    feed_cursor: {
      fields: { lastCursor: position, lastPrunedCursor: { ...position, defaultValue: 0 } },
    },
  },
} satisfies BetterAuthPlugin;

type OwnSchema = (typeof userPlatformSchema)['schema'];

/** A unique index that better-auth's own cannot say. */
export interface PuniConditionalUniqueIndex<Field extends string = string> {
  readonly name: string;
  readonly columns: readonly Field[];
  /** It holds for the rows in which each of these columns has the value beside it; absent, for all. */
  readonly where?: readonly (readonly [column: Field, value: string])[];
}

/** By table. Rows with a null in one of the columns are never duplicates, on either dialect. */
export const conditionalUniqueIndexes = {
  agent: [
    {
      name: 'agent_implicit_uidx',
      columns: ['implicitPerson', 'implicitClient', 'organization'],
    },
  ],
  grant: [
    {
      name: 'grant_active_self_uidx',
      columns: ['session', 'organization'],
      where: [
        ['kind', 'self'],
        ['state', 'active'],
      ],
    },
  ],
  organization_domain: [
    {
      name: 'organization_domain_verified_uidx',
      columns: ['domain'],
      where: [['state', 'verified']],
    },
  ],
  join_request: [
    {
      name: 'join_request_open_uidx',
      columns: ['organization', 'person'],
      where: [['state', 'open']],
    },
  ],
} as const satisfies {
  readonly [Name in keyof OwnSchema]?: readonly PuniConditionalUniqueIndex<
    keyof OwnSchema[Name]['fields'] & string
  >[];
};

/** Its type lets a table be undefined, which the type of a better-auth plugin does not. */
function scimPlugin(credentialHashSecret: string) {
  const { schema, ...plugin } = scim({
    connections: [],
    managedConnections: { credentialHashSecret },
  });
  const tables = Object.entries(schema).flatMap(([name, table]) =>
    table === undefined ? [] : [[name, table] as const],
  );
  return { ...plugin, schema: Object.fromEntries(tables) };
}

/**
 * The options that decide which tables and columns better-auth has; auth mounts the same ones.
 * `scimCredentialHashSecret` has at least 32 characters.
 */
export function authSchemaOptions({
  scimCredentialHashSecret,
}: {
  readonly scimCredentialHashSecret: string;
}) {
  return {
    rateLimit: { storage: 'database' },
    plugins: [
      organization(),
      sso({ domainVerification: { enabled: true } }),
      scimPlugin(scimCredentialHashSecret),
      passkey(),
      oauthProvider({ loginPage: '/sign-in', consentPage: '/consent' }),
      jwt(),
      oauthDeviceAuthorization(),
      userPlatformSchema,
    ],
  } satisfies BetterAuthOptions;
}

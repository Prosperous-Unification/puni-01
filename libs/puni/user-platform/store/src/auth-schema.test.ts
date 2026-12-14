import { describe, expect, test } from 'bun:test';
import { getSchema } from 'better-auth/db';

/** The tables better-auth has under the options auth mounts, each with its columns but `id`. */
async function mergedSchema() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { authSchemaOptions } = await import('./index');
  return getSchema(authSchemaOptions({ scimCredentialHashSecret: 'x'.repeat(32) }));
}

describe('[p10] an option of a plugin gives the merged schema', () => {
  test.each([
    ['rateLimit', ['key', 'count', 'lastRequest']],
    ['scimManagedConnection', ['connectionId', 'provisioningDomainId', 'status']],
    ['scimManagedCredential', ['credentialId', 'tokenDigest', 'revokedAt']],
    ['scimManagedConnectionEvent', ['eventKey', 'sequence', 'actorId']],
    ['ssoProvider', ['domainVerified']],
    ['deviceCode', ['resources', 'oauthClientId']],
  ])('%s with %j', async (table, columns) => {
    const fields = (await mergedSchema())[table]?.fields ?? {};
    expect(columns.filter((column) => !(column in fields))).toEqual([]);
  });
});

describe('[p10] a column auth adds to a table of better-auth, which no client may send:', () => {
  test.each([
    ['session', 'ssoConnection', { type: 'string', required: false }],
    ['session', 'signInMethod', { type: 'string', required: false }],
    ['session', 'signInProviderId', { type: 'string', required: false }],
    ['session', 'signInAccountId', { type: 'string', required: false }],
    ['session', 'reauthenticatedAt', { type: 'date', required: false }],
    ['user', 'signInsEnded', { type: 'number', defaultValue: 0 }],
    ['ssoProvider', 'externalIdClaim', { type: 'string', required: false }],
    ['ssoProvider', 'scimConnection', { type: 'string', required: false }],
    ['organization', 'dcrAllowed', { type: 'boolean', defaultValue: true }],
  ] as const)('%s.%s', async (table, column, field) => {
    expect((await mergedSchema())[table]?.fields[column]).toEqual({ ...field, input: false });
  });
});

/** Every table of auth's own with every column it has, those that may be empty marked `?`. */
const ownTables = {
  lock_row: [],
  principal: ['kind'],
  agent: ['name', 'organization', 'owner?', 'blueprint?', 'implicitPerson?', 'implicitClient?'],
  grant: [
    ...['kind', 'organization', 'person', 'session?', 'agent?', 'client?', 'ssoConnection?'],
    ...['scopes', 'targets', 'audience', 'parent?', 'depth', 'authorizedBy?', 'asThemself'],
    ...['consentReference?', 'version', 'expiresAt', 'idleUntil', 'state'],
    ...['createdAt', 'lastUsedAt?'],
  ],
  refresh_family: ['grant', 'keyThumbprint?', 'codeHash?', 'state'],
  refresh_token: ['family', 'hash', 'spentAt?', 'expiresAt'],
  organization_domain: [
    ...['organization', 'domain', 'challenge', 'state', 'missingSince?', 'discoveryConnection?'],
  ],
  join_policy: ['organization', 'domain', 'mode', 'defaultRole?'],
  join_request: ['organization', 'person', 'state', 'decidedBy?', 'decidedAt?'],
  consent_choice: [
    ...['person', 'client', 'session', 'requestDigest', 'organization'],
    ...['agent?', 'newAgentName?', 'asThemself'],
    ...['scopes', 'targets', 'lifetimeSeconds', 'state', 'expiresAt'],
  ],
  link_intent: [
    ...['person', 'session?', 'connection', 'oauthState?', 'authnRequestId?'],
    ...['createdAt', 'expiresAt'],
  ],
  device_extension: [
    ...['deviceCode', 'agent?', 'newAgentName?', 'organization?', 'scopes', 'targets'],
    ...['lifetimeSeconds', 'hostName?', 'dpopJkt?', 'approvingSession?'],
  ],
  dpop_proof: ['keyThumbprint', 'proofId', 'expiresAt'],
  rollout: [
    ...['organization', 'state', 'graceDate?'],
    ...['openingAdmin?', 'openingConnection?', 'openingSignInAt?'],
  ],
  link_prompt: ['organization', 'person', 'postponedAt'],
  recovery: ['organization', 'owner', 'session', 'openedAt', 'endsAt'],
  session_policy: ['organization', 'lifetimeSeconds', 'idleTimeoutSeconds'],
  idp_certificate: ['connection', 'fingerprint', 'notAfter'],
  activity_log: [
    ...['organization', 'actorKind', 'actorId?', 'session?', 'action', 'target', 'summary', 'at'],
  ],
  rate_counter: ['keyHash', 'windowStart', 'count'],
  sign_in_counter: ['value'],
  event: ['topic', 'sequence', 'cursor', 'kind', 'payload', 'at'],
  feed_topic: ['topic', 'lastSequence', 'lastPrunedSequence'],
  feed_cursor: ['lastCursor', 'lastPrunedCursor'],
} satisfies Readonly<Record<string, readonly string[]>>;

describe("[p10] auth's own tables in the merged schema", () => {
  test.each(Object.entries(ownTables))('%s has the columns %j', async (table, columns) => {
    const fields = Object.entries((await mergedSchema())[table]?.fields ?? { missing: {} });
    expect(fields.map(([name, { required }]) => (required === false ? `${name}?` : name))).toEqual(
      columns,
    );
  });

  test('are all that its plugin declares beside the tables it adds to', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { userPlatformSchema } = await import('./auth-schema');
    const extended = ['session', 'user', 'account', 'organization', 'member', 'ssoProvider'];
    expect(Object.keys(userPlatformSchema.schema).sort()).toEqual(
      [...extended, ...Object.keys(ownTables)].sort(),
    );
  });
});

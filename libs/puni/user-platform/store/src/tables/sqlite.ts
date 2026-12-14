import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/* eslint-disable max-lines -- generated whole by generate-tables.repository.ts */

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique('user_email_uidx'),
  emailVerified: integer('emailVerified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  signInsEnded: integer('signInsEnded').notNull().default(0),
});

export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    token: text('token').notNull().unique('session_token_uidx'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
    ipAddress: text('ipAddress'),
    userAgent: text('userAgent'),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    activeOrganizationId: text('activeOrganizationId'),
    ssoConnection: text('ssoConnection'),
    signInMethod: text('signInMethod'),
    signInProviderId: text('signInProviderId'),
    signInAccountId: text('signInAccountId'),
    reauthenticatedAt: integer('reauthenticatedAt', { mode: 'timestamp_ms' }),
  },
  (table) => [index('session_userId_idx').on(table.userId)],
);

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('accountId').notNull(),
    providerId: text('providerId').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('accessToken'),
    refreshToken: text('refreshToken'),
    idToken: text('idToken'),
    accessTokenExpiresAt: integer('accessTokenExpiresAt', { mode: 'timestamp_ms' }),
    refreshTokenExpiresAt: integer('refreshTokenExpiresAt', { mode: 'timestamp_ms' }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('account_userId_idx').on(table.userId),
    uniqueIndex('account_providerId_accountId_uidx').on(table.providerId, table.accountId),
  ],
);

export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);

export const organization = sqliteTable('organization', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique('organization_slug_uidx'),
  logo: text('logo'),
  createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
  metadata: text('metadata'),
  dcrAllowed: integer('dcrAllowed', { mode: 'boolean' }).notNull().default(true),
});

export const member = sqliteTable(
  'member',
  {
    id: text('id').primaryKey(),
    organizationId: text('organizationId')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('member_organizationId_idx').on(table.organizationId),
    index('member_userId_idx').on(table.userId),
    uniqueIndex('member_organizationId_userId_uidx').on(table.organizationId, table.userId),
  ],
);

export const invitation = sqliteTable(
  'invitation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organizationId')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role'),
    status: text('status').notNull().default('pending'),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    inviterId: text('inviterId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [
    index('invitation_organizationId_idx').on(table.organizationId),
    index('invitation_email_idx').on(table.email),
  ],
);

export const ssoProvider = sqliteTable('ssoProvider', {
  id: text('id').primaryKey(),
  issuer: text('issuer').notNull(),
  oidcConfig: text('oidcConfig'),
  samlConfig: text('samlConfig'),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  providerId: text('providerId').notNull().unique('ssoProvider_providerId_uidx'),
  organizationId: text('organizationId'),
  domain: text('domain').notNull(),
  domainVerified: integer('domainVerified', { mode: 'boolean' }),
  externalIdClaim: text('externalIdClaim'),
  scimConnection: text('scimConnection'),
});

export const scimManagedConnection = sqliteTable(
  'scimManagedConnection',
  {
    id: text('id').primaryKey(),
    creationRequestId: text('creationRequestId')
      .notNull()
      .unique('scimManagedConnection_creationRequestId_uidx'),
    connectionId: text('connectionId').notNull().unique('scimManagedConnection_connectionId_uidx'),
    provisioningDomainId: text('provisioningDomainId').notNull(),
    status: text('status').notNull(),
    revision: integer('revision').notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    createdBy: text('createdBy').notNull(),
    decommissionStartedAt: integer('decommissionStartedAt', { mode: 'timestamp_ms' }),
    decommissionStartedBy: text('decommissionStartedBy'),
    decommissionedAt: integer('decommissionedAt', { mode: 'timestamp_ms' }),
    decommissionedBy: text('decommissionedBy'),
  },
  (table) => [
    index('scimManagedConnection_provisioningDomainId_idx').on(table.provisioningDomainId),
  ],
);

export const scimManagedCredential = sqliteTable(
  'scimManagedCredential',
  {
    id: text('id').primaryKey(),
    connectionRecordId: text('connectionRecordId')
      .notNull()
      .references(() => scimManagedConnection.id, { onDelete: 'cascade' }),
    credentialId: text('credentialId').notNull().unique('scimManagedCredential_credentialId_uidx'),
    tokenDigest: text('tokenDigest').notNull(),
    hashVersion: text('hashVersion').notNull(),
    activeSlotKey: text('activeSlotKey')
      .notNull()
      .unique('scimManagedCredential_activeSlotKey_uidx'),
    status: text('status').notNull(),
    serializedScopes: text('serializedScopes').notNull(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    createdBy: text('createdBy').notNull(),
    lastUsedAt: integer('lastUsedAt', { mode: 'timestamp_ms' }),
    revokedAt: integer('revokedAt', { mode: 'timestamp_ms' }),
    revokedBy: text('revokedBy'),
    decommissionedAt: integer('decommissionedAt', { mode: 'timestamp_ms' }),
  },
  (table) => [index('scimManagedCredential_connectionRecordId_idx').on(table.connectionRecordId)],
);

export const scimManagedConnectionEvent = sqliteTable(
  'scimManagedConnectionEvent',
  {
    id: text('id').primaryKey(),
    connectionRecordId: text('connectionRecordId')
      .notNull()
      .references(() => scimManagedConnection.id, { onDelete: 'cascade' }),
    eventKey: text('eventKey').notNull().unique('scimManagedConnectionEvent_eventKey_uidx'),
    sequence: integer('sequence').notNull(),
    type: text('type').notNull(),
    actorId: text('actorId').notNull(),
    credentialId: text('credentialId'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('scimManagedConnectionEvent_connectionRecordId_idx').on(table.connectionRecordId),
  ],
);

export const scimConnectionBinding = sqliteTable(
  'scimConnectionBinding',
  {
    id: text('id').primaryKey(),
    connectionId: text('connectionId').notNull(),
    connectionKey: text('connectionKey')
      .notNull()
      .unique('scimConnectionBinding_connectionKey_uidx'),
    provisioningDomainId: text('provisioningDomainId').notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    decommissionedAt: integer('decommissionedAt', { mode: 'timestamp_ms' }),
    decommissionStatus: text('decommissionStatus').notNull().default('active'),
    decommissionCursorUserId: text('decommissionCursorUserId'),
    decommissionReconciledUserCount: integer('decommissionReconciledUserCount')
      .notNull()
      .default(0),
    decommissionBatchCount: integer('decommissionBatchCount').notNull().default(0),
    decommissionRevision: integer('decommissionRevision').notNull().default(0),
    decommissionCompletedAt: integer('decommissionCompletedAt', { mode: 'timestamp_ms' }),
    decommissionLeaseId: text('decommissionLeaseId'),
    decommissionLeaseExpiresAt: integer('decommissionLeaseExpiresAt', { mode: 'timestamp_ms' }),
  },
  (table) => [index('scimConnectionBinding_connectionId_idx').on(table.connectionId)],
);

export const scimIdentityTombstone = sqliteTable(
  'scimIdentityTombstone',
  {
    id: text('id').primaryKey(),
    connectionId: text('connectionId').notNull(),
    provisioningDomainId: text('provisioningDomainId').notNull(),
    externalId: text('externalId').notNull(),
    externalIdKey: text('externalIdKey')
      .notNull()
      .unique('scimIdentityTombstone_externalIdKey_uidx'),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    profile: text('profile').notNull(),
    deletedAt: integer('deletedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('scimIdentityTombstone_connectionId_idx').on(table.connectionId),
    index('scimIdentityTombstone_provisioningDomainId_idx').on(table.provisioningDomainId),
    index('scimIdentityTombstone_userId_idx').on(table.userId),
  ],
);

export const scimSubject = sqliteTable(
  'scimSubject',
  {
    id: text('id').primaryKey(),
    userId: text('userId')
      .notNull()
      .unique('scimSubject_userId_uidx')
      .references(() => user.id, { onDelete: 'cascade' }),
    profileSourceId: text('profileSourceId'),
    revision: integer('revision').notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('scimSubject_profileSourceId_idx').on(table.profileSourceId)],
);

export const scimUser = sqliteTable(
  'scimUser',
  {
    id: text('id').primaryKey(),
    connectionId: text('connectionId').notNull(),
    provisioningDomainId: text('provisioningDomainId').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    connectionUserKey: text('connectionUserKey')
      .notNull()
      .unique('scimUser_connectionUserKey_uidx'),
    userName: text('userName').notNull(),
    userNameKey: text('userNameKey').notNull().unique('scimUser_userNameKey_uidx'),
    primaryEmail: text('primaryEmail').notNull(),
    workEmailValueIndex: text('workEmailValueIndex').notNull(),
    emailValueIndex: text('emailValueIndex').notNull(),
    displayName: text('displayName').notNull(),
    formattedName: text('formattedName').notNull(),
    givenName: text('givenName'),
    familyName: text('familyName'),
    serializedEmails: text('serializedEmails').notNull(),
    serializedAttributes: text('serializedAttributes'),
    externalId: text('externalId'),
    externalIdKey: text('externalIdKey').unique('scimUser_externalIdKey_uidx'),
    active: integer('active', { mode: 'boolean' }).notNull(),
    orderKey: text('orderKey').notNull().unique('scimUser_orderKey_uidx'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('scimUser_connectionId_idx').on(table.connectionId),
    index('scimUser_provisioningDomainId_idx').on(table.provisioningDomainId),
    index('scimUser_userId_idx').on(table.userId),
  ],
);

export const scimProjectionGrant = sqliteTable(
  'scimProjectionGrant',
  {
    id: text('id').primaryKey(),
    connectionId: text('connectionId').notNull(),
    provisioningDomainId: text('provisioningDomainId').notNull(),
    scimUserId: text('scimUserId')
      .notNull()
      .references(() => scimUser.id, { onDelete: 'cascade' }),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    sourceKind: text('sourceKind').notNull(),
    sourceId: text('sourceId').notNull(),
    sourceValue: text('sourceValue'),
    role: text('role').notNull(),
    grantKey: text('grantKey').notNull().unique('scimProjectionGrant_grantKey_uidx'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('scimProjectionGrant_connectionId_idx').on(table.connectionId),
    index('scimProjectionGrant_provisioningDomainId_idx').on(table.provisioningDomainId),
    index('scimProjectionGrant_scimUserId_idx').on(table.scimUserId),
    index('scimProjectionGrant_userId_idx').on(table.userId),
  ],
);

export const scimGroup = sqliteTable(
  'scimGroup',
  {
    id: text('id').primaryKey(),
    connectionId: text('connectionId').notNull(),
    provisioningDomainId: text('provisioningDomainId').notNull(),
    revision: integer('revision').notNull().default(0),
    displayName: text('displayName').notNull(),
    displayNameKey: text('displayNameKey').notNull().unique('scimGroup_displayNameKey_uidx'),
    externalId: text('externalId'),
    externalIdKey: text('externalIdKey').unique('scimGroup_externalIdKey_uidx'),
    orderKey: text('orderKey').notNull().unique('scimGroup_orderKey_uidx'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('scimGroup_connectionId_idx').on(table.connectionId),
    index('scimGroup_provisioningDomainId_idx').on(table.provisioningDomainId),
  ],
);

export const scimGroupMember = sqliteTable(
  'scimGroupMember',
  {
    id: text('id').primaryKey(),
    connectionId: text('connectionId').notNull(),
    groupId: text('groupId')
      .notNull()
      .references(() => scimGroup.id, { onDelete: 'cascade' }),
    scimUserId: text('scimUserId')
      .notNull()
      .references(() => scimUser.id, { onDelete: 'cascade' }),
    membershipKey: text('membershipKey').notNull().unique('scimGroupMember_membershipKey_uidx'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('scimGroupMember_connectionId_idx').on(table.connectionId),
    index('scimGroupMember_groupId_idx').on(table.groupId),
    index('scimGroupMember_scimUserId_idx').on(table.scimUserId),
  ],
);

export const passkey = sqliteTable(
  'passkey',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    publicKey: text('publicKey').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    credentialID: text('credentialID').notNull(),
    counter: integer('counter').notNull(),
    deviceType: text('deviceType').notNull(),
    backedUp: integer('backedUp', { mode: 'boolean' }).notNull(),
    transports: text('transports'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }),
    aaguid: text('aaguid'),
  },
  (table) => [
    index('passkey_userId_idx').on(table.userId),
    index('passkey_credentialID_idx').on(table.credentialID),
  ],
);

export const oauthClient = sqliteTable(
  'oauthClient',
  {
    id: text('id').primaryKey(),
    clientId: text('clientId').notNull().unique('oauthClient_clientId_uidx'),
    clientSecret: text('clientSecret'),
    clientDiscoveryId: text('clientDiscoveryId'),
    disabled: integer('disabled', { mode: 'boolean' }).default(false),
    skipConsent: integer('skipConsent', { mode: 'boolean' }),
    enableEndSession: integer('enableEndSession', { mode: 'boolean' }),
    subjectType: text('subjectType'),
    scopes: text('scopes'),
    clientCredentialsScopes: text('clientCredentialsScopes').default('[]'),
    userId: text('userId').references(() => user.id, { onDelete: 'cascade' }),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }),
    name: text('name'),
    uri: text('uri'),
    icon: text('icon'),
    contacts: text('contacts'),
    tos: text('tos'),
    policy: text('policy'),
    softwareId: text('softwareId'),
    softwareVersion: text('softwareVersion'),
    softwareStatement: text('softwareStatement'),
    redirectUris: text('redirectUris').notNull(),
    postLogoutRedirectUris: text('postLogoutRedirectUris'),
    backchannelLogoutUri: text('backchannelLogoutUri'),
    backchannelLogoutSessionRequired: integer('backchannelLogoutSessionRequired', {
      mode: 'boolean',
    }),
    tokenEndpointAuthMethod: text('tokenEndpointAuthMethod'),
    applicationType: text('applicationType'),
    jwks: text('jwks'),
    jwksUri: text('jwksUri'),
    grantTypes: text('grantTypes'),
    responseTypes: text('responseTypes'),
    requirePKCE: integer('requirePKCE', { mode: 'boolean' }),
    dpopBoundAccessTokens: integer('dpopBoundAccessTokens', { mode: 'boolean' }).default(false),
    referenceId: text('referenceId'),
    metadata: text('metadata'),
  },
  (table) => [index('oauthClient_userId_idx').on(table.userId)],
);

export const oauthResource = sqliteTable('oauthResource', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull().unique('oauthResource_identifier_uidx'),
  name: text('name').notNull(),
  accessTokenTtl: integer('accessTokenTtl'),
  refreshTokenTtl: integer('refreshTokenTtl'),
  signingAlgorithm: text('signingAlgorithm'),
  signingKeyId: text('signingKeyId'),
  allowedScopes: text('allowedScopes'),
  customClaims: text('customClaims'),
  dpopBoundAccessTokensRequired: integer('dpopBoundAccessTokensRequired', {
    mode: 'boolean',
  }).default(false),
  disabled: integer('disabled', { mode: 'boolean' }).default(false),
  createdAt: integer('createdAt', { mode: 'timestamp_ms' }),
  updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }),
  policyVersion: integer('policyVersion').default(1),
  metadata: text('metadata'),
});

export const oauthClientResource = sqliteTable(
  'oauthClientResource',
  {
    id: text('id').primaryKey(),
    clientId: text('clientId')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    resourceId: text('resourceId')
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: 'cascade' }),
    metadata: text('metadata'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }),
  },
  (table) => [
    index('oauthClientResource_clientId_idx').on(table.clientId),
    index('oauthClientResource_resourceId_idx').on(table.resourceId),
    uniqueIndex('oauthClientResource_clientId_resourceId_uidx').on(
      table.clientId,
      table.resourceId,
    ),
  ],
);

export const oauthRefreshToken = sqliteTable(
  'oauthRefreshToken',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique('oauthRefreshToken_token_uidx'),
    clientId: text('clientId')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('sessionId').references(() => session.id, { onDelete: 'set null' }),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('referenceId'),
    authorizationCodeId: text('authorizationCodeId'),
    resources: text('resources'),
    requestedUserInfoClaims: text('requestedUserInfoClaims'),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    revoked: integer('revoked', { mode: 'timestamp_ms' }),
    rotatedAt: integer('rotatedAt', { mode: 'timestamp_ms' }),
    rotationReplayResponse: text('rotationReplayResponse'),
    rotationReplayExpiresAt: integer('rotationReplayExpiresAt', { mode: 'timestamp_ms' }),
    authTime: integer('authTime', { mode: 'timestamp_ms' }),
    confirmation: text('confirmation'),
    scopes: text('scopes').notNull(),
  },
  (table) => [
    index('oauthRefreshToken_clientId_idx').on(table.clientId),
    index('oauthRefreshToken_sessionId_idx').on(table.sessionId),
    index('oauthRefreshToken_userId_idx').on(table.userId),
    index('oauthRefreshToken_authorizationCodeId_idx').on(table.authorizationCodeId),
  ],
);

export const oauthAccessToken = sqliteTable(
  'oauthAccessToken',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique('oauthAccessToken_token_uidx'),
    clientId: text('clientId')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('sessionId').references(() => session.id, { onDelete: 'set null' }),
    userId: text('userId').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('referenceId'),
    authorizationCodeId: text('authorizationCodeId'),
    resources: text('resources'),
    requestedUserInfoClaims: text('requestedUserInfoClaims'),
    refreshId: text('refreshId').references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    revoked: integer('revoked', { mode: 'timestamp_ms' }),
    confirmation: text('confirmation'),
    scopes: text('scopes').notNull(),
  },
  (table) => [
    index('oauthAccessToken_clientId_idx').on(table.clientId),
    index('oauthAccessToken_sessionId_idx').on(table.sessionId),
    index('oauthAccessToken_userId_idx').on(table.userId),
    index('oauthAccessToken_authorizationCodeId_idx').on(table.authorizationCodeId),
    index('oauthAccessToken_refreshId_idx').on(table.refreshId),
  ],
);

export const oauthConsent = sqliteTable(
  'oauthConsent',
  {
    id: text('id').primaryKey(),
    clientId: text('clientId')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    userId: text('userId').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('referenceId'),
    resources: text('resources'),
    requestedUserInfoClaims: text('requestedUserInfoClaims'),
    scopes: text('scopes').notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('oauthConsent_clientId_idx').on(table.clientId),
    index('oauthConsent_userId_idx').on(table.userId),
  ],
);

export const oauthClientAssertion = sqliteTable('oauthClientAssertion', {
  id: text('id').primaryKey(),
  expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
});

export const jwks = sqliteTable('jwks', {
  id: text('id').primaryKey(),
  publicKey: text('publicKey').notNull(),
  privateKey: text('privateKey').notNull(),
  createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
  expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }),
  alg: text('alg'),
  crv: text('crv'),
});

export const deviceCode = sqliteTable(
  'deviceCode',
  {
    id: text('id').primaryKey(),
    deviceCode: text('deviceCode').notNull(),
    userCode: text('userCode').notNull(),
    userId: text('userId'),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    status: text('status').notNull(),
    lastPolledAt: integer('lastPolledAt', { mode: 'timestamp_ms' }),
    pollingInterval: integer('pollingInterval'),
    clientId: text('clientId'),
    scope: text('scope'),
    resources: text('resources'),
    oauthClientId: text('oauthClientId'),
  },
  (table) => [
    uniqueIndex('deviceCode_deviceCode_uidx').on(table.deviceCode),
    uniqueIndex('deviceCode_userCode_uidx').on(table.userCode),
  ],
);

export const lock_row = sqliteTable('lock_row', { id: text('id').primaryKey() });

export const principal = sqliteTable('principal', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
});

export const agent = sqliteTable(
  'agent',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    organization: text('organization').notNull(),
    owner: text('owner'),
    blueprint: text('blueprint'),
    implicitPerson: text('implicitPerson'),
    implicitClient: text('implicitClient'),
  },
  (table) => [
    index('agent_owner_idx').on(table.owner),
    uniqueIndex('agent_implicit_uidx').on(
      table.implicitPerson,
      table.implicitClient,
      table.organization,
    ),
  ],
);

export const grant = sqliteTable(
  'grant',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    organization: text('organization').notNull(),
    person: text('person').notNull(),
    session: text('session'),
    agent: text('agent'),
    client: text('client'),
    ssoConnection: text('ssoConnection'),
    scopes: text('scopes').notNull(),
    targets: text('targets').notNull(),
    audience: text('audience').notNull(),
    parent: text('parent'),
    depth: integer('depth').notNull(),
    authorizedBy: text('authorizedBy'),
    asThemself: integer('asThemself', { mode: 'boolean' }).notNull(),
    consentReference: text('consentReference'),
    version: integer('version').notNull(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
    idleUntil: integer('idleUntil', { mode: 'timestamp_ms' }).notNull(),
    state: text('state').notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    lastUsedAt: integer('lastUsedAt', { mode: 'timestamp_ms' }),
  },
  (table) => [
    index('grant_organization_idx').on(table.organization),
    index('grant_person_idx').on(table.person),
    index('grant_session_idx').on(table.session),
    index('grant_agent_idx').on(table.agent),
    index('grant_parent_idx').on(table.parent),
    uniqueIndex('grant_active_self_uidx')
      .on(table.session, table.organization)
      .where(sql`${table.kind} = 'self' and ${table.state} = 'active'`),
  ],
);

export const refresh_family = sqliteTable(
  'refresh_family',
  {
    id: text('id').primaryKey(),
    grant: text('grant').notNull(),
    keyThumbprint: text('keyThumbprint'),
    codeHash: text('codeHash'),
    state: text('state').notNull(),
  },
  (table) => [
    index('refresh_family_grant_idx').on(table.grant),
    index('refresh_family_codeHash_idx').on(table.codeHash),
  ],
);

export const refresh_token = sqliteTable(
  'refresh_token',
  {
    id: text('id').primaryKey(),
    family: text('family').notNull(),
    hash: text('hash').notNull().unique('refresh_token_hash_uidx'),
    spentAt: integer('spentAt', { mode: 'timestamp_ms' }),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('refresh_token_family_idx').on(table.family)],
);

export const organization_domain = sqliteTable(
  'organization_domain',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    challenge: text('challenge').notNull(),
    state: text('state').notNull(),
    missingSince: integer('missingSince', { mode: 'timestamp_ms' }),
    discoveryConnection: text('discoveryConnection'),
  },
  (table) => [
    uniqueIndex('organization_domain_organization_domain_uidx').on(
      table.organization,
      table.domain,
    ),
    uniqueIndex('organization_domain_verified_uidx')
      .on(table.domain)
      .where(sql`${table.state} = 'verified'`),
  ],
);

export const join_policy = sqliteTable(
  'join_policy',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    mode: text('mode').notNull(),
    defaultRole: text('defaultRole'),
  },
  (table) => [
    uniqueIndex('join_policy_organization_domain_uidx').on(table.organization, table.domain),
  ],
);

export const join_request = sqliteTable(
  'join_request',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    person: text('person').notNull(),
    state: text('state').notNull(),
    decidedBy: text('decidedBy'),
    decidedAt: integer('decidedAt', { mode: 'timestamp_ms' }),
  },
  (table) => [
    index('join_request_organization_idx').on(table.organization),
    uniqueIndex('join_request_open_uidx')
      .on(table.organization, table.person)
      .where(sql`${table.state} = 'open'`),
  ],
);

export const consent_choice = sqliteTable(
  'consent_choice',
  {
    id: text('id').primaryKey(),
    person: text('person').notNull(),
    client: text('client').notNull(),
    session: text('session').notNull(),
    requestDigest: text('requestDigest').notNull(),
    organization: text('organization').notNull(),
    agent: text('agent'),
    newAgentName: text('newAgentName'),
    asThemself: integer('asThemself', { mode: 'boolean' }).notNull(),
    scopes: text('scopes').notNull(),
    targets: text('targets').notNull(),
    lifetimeSeconds: integer('lifetimeSeconds').notNull(),
    state: text('state').notNull(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('consent_choice_session_idx').on(table.session),
    index('consent_choice_requestDigest_idx').on(table.requestDigest),
  ],
);

export const link_intent = sqliteTable(
  'link_intent',
  {
    id: text('id').primaryKey(),
    person: text('person').notNull(),
    session: text('session'),
    connection: text('connection').notNull(),
    oauthState: text('oauthState'),
    authnRequestId: text('authnRequestId'),
    createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('link_intent_person_idx').on(table.person),
    index('link_intent_oauthState_idx').on(table.oauthState),
    index('link_intent_authnRequestId_idx').on(table.authnRequestId),
  ],
);

export const device_extension = sqliteTable('device_extension', {
  id: text('id').primaryKey(),
  deviceCode: text('deviceCode').notNull().unique('device_extension_deviceCode_uidx'),
  agent: text('agent'),
  newAgentName: text('newAgentName'),
  organization: text('organization'),
  scopes: text('scopes').notNull(),
  targets: text('targets').notNull(),
  lifetimeSeconds: integer('lifetimeSeconds').notNull(),
  hostName: text('hostName'),
  dpopJkt: text('dpopJkt'),
  approvingSession: text('approvingSession'),
});

export const dpop_proof = sqliteTable(
  'dpop_proof',
  {
    id: text('id').primaryKey(),
    keyThumbprint: text('keyThumbprint').notNull(),
    proofId: text('proofId').notNull(),
    expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('dpop_proof_expiresAt_idx').on(table.expiresAt),
    uniqueIndex('dpop_proof_keyThumbprint_proofId_uidx').on(table.keyThumbprint, table.proofId),
  ],
);

export const rollout = sqliteTable('rollout', {
  id: text('id').primaryKey(),
  organization: text('organization')
    .notNull()
    .unique('rollout_organization_uidx')
    .references(() => organization.id, { onDelete: 'cascade' }),
  state: text('state').notNull().default('off'),
  graceDate: integer('graceDate', { mode: 'timestamp_ms' }),
  openingAdmin: text('openingAdmin'),
  openingConnection: text('openingConnection'),
  openingSignInAt: integer('openingSignInAt', { mode: 'timestamp_ms' }),
});

export const link_prompt = sqliteTable(
  'link_prompt',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    person: text('person').notNull(),
    postponedAt: integer('postponedAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    uniqueIndex('link_prompt_organization_person_uidx').on(table.organization, table.person),
  ],
);

export const recovery = sqliteTable(
  'recovery',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    owner: text('owner').notNull(),
    session: text('session').notNull(),
    openedAt: integer('openedAt', { mode: 'timestamp_ms' }).notNull(),
    endsAt: integer('endsAt', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('recovery_organization_idx').on(table.organization)],
);

export const session_policy = sqliteTable('session_policy', {
  id: text('id').primaryKey(),
  organization: text('organization')
    .notNull()
    .unique('session_policy_organization_uidx')
    .references(() => organization.id, { onDelete: 'cascade' }),
  lifetimeSeconds: integer('lifetimeSeconds').notNull(),
  idleTimeoutSeconds: integer('idleTimeoutSeconds').notNull(),
});

export const idp_certificate = sqliteTable(
  'idp_certificate',
  {
    id: text('id').primaryKey(),
    connection: text('connection').notNull(),
    fingerprint: text('fingerprint').notNull(),
    notAfter: integer('notAfter', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    uniqueIndex('idp_certificate_connection_fingerprint_uidx').on(
      table.connection,
      table.fingerprint,
    ),
  ],
);

export const activity_log = sqliteTable(
  'activity_log',
  {
    id: text('id').primaryKey(),
    organization: text('organization').notNull(),
    actorKind: text('actorKind').notNull(),
    actorId: text('actorId'),
    session: text('session'),
    action: text('action').notNull(),
    target: text('target').notNull(),
    summary: text('summary').notNull(),
    at: integer('at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [index('activity_log_organization_at_idx').on(table.organization, table.at)],
);

export const rate_counter = sqliteTable(
  'rate_counter',
  {
    id: text('id').primaryKey(),
    keyHash: text('keyHash').notNull(),
    windowStart: integer('windowStart', { mode: 'timestamp_ms' }).notNull(),
    count: integer('count').notNull(),
  },
  (table) => [
    uniqueIndex('rate_counter_keyHash_windowStart_uidx').on(table.keyHash, table.windowStart),
  ],
);

export const sign_in_counter = sqliteTable('sign_in_counter', {
  id: text('id').primaryKey(),
  value: integer('value').notNull(),
});

export const event = sqliteTable(
  'event',
  {
    id: text('id').primaryKey(),
    topic: text('topic').notNull(),
    sequence: integer('sequence').notNull(),
    cursor: integer('cursor').notNull().unique('event_cursor_uidx'),
    kind: text('kind').notNull(),
    payload: text('payload').notNull(),
    at: integer('at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('event_at_idx').on(table.at),
    uniqueIndex('event_topic_sequence_uidx').on(table.topic, table.sequence),
  ],
);

export const feed_topic = sqliteTable('feed_topic', {
  id: text('id').primaryKey(),
  topic: text('topic').notNull().unique('feed_topic_topic_uidx'),
  lastSequence: integer('lastSequence').notNull(),
  lastPrunedSequence: integer('lastPrunedSequence').notNull().default(0),
});

export const feed_cursor = sqliteTable('feed_cursor', {
  id: text('id').primaryKey(),
  lastCursor: integer('lastCursor').notNull(),
  lastPrunedCursor: integer('lastPrunedCursor').notNull().default(0),
});

export const rateLimit = sqliteTable('rateLimit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique('rateLimit_key_uidx'),
  count: integer('count').notNull(),
  lastRequest: integer('lastRequest').notNull(),
});

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/* eslint-disable max-lines -- generated whole by generate-tables.repository.ts */

export const puniAuth = pgSchema('puni_auth');

export const user = puniAuth.table('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique('user_email_uidx'),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  signInsEnded: integer('signInsEnded').notNull().default(0),
});

export const session = puniAuth.table(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique('session_token_uidx'),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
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
    reauthenticatedAt: timestamp('reauthenticatedAt', { withTimezone: true }),
  },
  (table) => [index('session_userId_idx').on(table.userId)],
);

export const account = puniAuth.table(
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
    accessTokenExpiresAt: timestamp('accessTokenExpiresAt', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('account_userId_idx').on(table.userId),
    uniqueIndex('account_providerId_accountId_uidx').on(table.providerId, table.accountId),
  ],
);

export const verification = puniAuth.table(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);

export const organization = puniAuth.table('organization', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique('organization_slug_uidx'),
  logo: text('logo'),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  metadata: text('metadata'),
  dcrAllowed: boolean('dcrAllowed').notNull().default(true),
});

export const member = puniAuth.table(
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
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('member_organizationId_idx').on(table.organizationId),
    index('member_userId_idx').on(table.userId),
    uniqueIndex('member_organizationId_userId_uidx').on(table.organizationId, table.userId),
  ],
);

export const invitation = puniAuth.table(
  'invitation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organizationId')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role'),
    status: text('status').notNull().default('pending'),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    inviterId: text('inviterId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [
    index('invitation_organizationId_idx').on(table.organizationId),
    index('invitation_email_idx').on(table.email),
  ],
);

export const ssoProvider = puniAuth.table('ssoProvider', {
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
  domainVerified: boolean('domainVerified'),
  externalIdClaim: text('externalIdClaim'),
  scimConnection: text('scimConnection'),
});

export const scimManagedConnection = puniAuth.table(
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
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    createdBy: text('createdBy').notNull(),
    decommissionStartedAt: timestamp('decommissionStartedAt', { withTimezone: true }),
    decommissionStartedBy: text('decommissionStartedBy'),
    decommissionedAt: timestamp('decommissionedAt', { withTimezone: true }),
    decommissionedBy: text('decommissionedBy'),
  },
  (table) => [
    index('scimManagedConnection_provisioningDomainId_idx').on(table.provisioningDomainId),
  ],
);

export const scimManagedCredential = puniAuth.table(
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
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    createdBy: text('createdBy').notNull(),
    lastUsedAt: timestamp('lastUsedAt', { withTimezone: true }),
    revokedAt: timestamp('revokedAt', { withTimezone: true }),
    revokedBy: text('revokedBy'),
    decommissionedAt: timestamp('decommissionedAt', { withTimezone: true }),
  },
  (table) => [index('scimManagedCredential_connectionRecordId_idx').on(table.connectionRecordId)],
);

export const scimManagedConnectionEvent = puniAuth.table(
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
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('scimManagedConnectionEvent_connectionRecordId_idx').on(table.connectionRecordId),
  ],
);

export const scimConnectionBinding = puniAuth.table(
  'scimConnectionBinding',
  {
    id: text('id').primaryKey(),
    connectionId: text('connectionId').notNull(),
    connectionKey: text('connectionKey')
      .notNull()
      .unique('scimConnectionBinding_connectionKey_uidx'),
    provisioningDomainId: text('provisioningDomainId').notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    decommissionedAt: timestamp('decommissionedAt', { withTimezone: true }),
    decommissionStatus: text('decommissionStatus').notNull().default('active'),
    decommissionCursorUserId: text('decommissionCursorUserId'),
    decommissionReconciledUserCount: integer('decommissionReconciledUserCount')
      .notNull()
      .default(0),
    decommissionBatchCount: integer('decommissionBatchCount').notNull().default(0),
    decommissionRevision: integer('decommissionRevision').notNull().default(0),
    decommissionCompletedAt: timestamp('decommissionCompletedAt', { withTimezone: true }),
    decommissionLeaseId: text('decommissionLeaseId'),
    decommissionLeaseExpiresAt: timestamp('decommissionLeaseExpiresAt', { withTimezone: true }),
  },
  (table) => [index('scimConnectionBinding_connectionId_idx').on(table.connectionId)],
);

export const scimIdentityTombstone = puniAuth.table(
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
    deletedAt: timestamp('deletedAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('scimIdentityTombstone_connectionId_idx').on(table.connectionId),
    index('scimIdentityTombstone_provisioningDomainId_idx').on(table.provisioningDomainId),
    index('scimIdentityTombstone_userId_idx').on(table.userId),
  ],
);

export const scimSubject = puniAuth.table(
  'scimSubject',
  {
    id: text('id').primaryKey(),
    userId: text('userId')
      .notNull()
      .unique('scimSubject_userId_uidx')
      .references(() => user.id, { onDelete: 'cascade' }),
    profileSourceId: text('profileSourceId'),
    revision: integer('revision').notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (table) => [index('scimSubject_profileSourceId_idx').on(table.profileSourceId)],
);

export const scimUser = puniAuth.table(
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
    active: boolean('active').notNull(),
    orderKey: text('orderKey').notNull().unique('scimUser_orderKey_uidx'),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('scimUser_connectionId_idx').on(table.connectionId),
    index('scimUser_provisioningDomainId_idx').on(table.provisioningDomainId),
    index('scimUser_userId_idx').on(table.userId),
  ],
);

export const scimProjectionGrant = puniAuth.table(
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
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('scimProjectionGrant_connectionId_idx').on(table.connectionId),
    index('scimProjectionGrant_provisioningDomainId_idx').on(table.provisioningDomainId),
    index('scimProjectionGrant_scimUserId_idx').on(table.scimUserId),
    index('scimProjectionGrant_userId_idx').on(table.userId),
  ],
);

export const scimGroup = puniAuth.table(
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
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('scimGroup_connectionId_idx').on(table.connectionId),
    index('scimGroup_provisioningDomainId_idx').on(table.provisioningDomainId),
  ],
);

export const scimGroupMember = puniAuth.table(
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
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('scimGroupMember_connectionId_idx').on(table.connectionId),
    index('scimGroupMember_groupId_idx').on(table.groupId),
    index('scimGroupMember_scimUserId_idx').on(table.scimUserId),
  ],
);

export const passkey = puniAuth.table(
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
    backedUp: boolean('backedUp').notNull(),
    transports: text('transports'),
    createdAt: timestamp('createdAt', { withTimezone: true }),
    aaguid: text('aaguid'),
  },
  (table) => [
    index('passkey_userId_idx').on(table.userId),
    index('passkey_credentialID_idx').on(table.credentialID),
  ],
);

export const oauthClient = puniAuth.table(
  'oauthClient',
  {
    id: text('id').primaryKey(),
    clientId: text('clientId').notNull().unique('oauthClient_clientId_uidx'),
    clientSecret: text('clientSecret'),
    clientDiscoveryId: text('clientDiscoveryId'),
    disabled: boolean('disabled').default(false),
    skipConsent: boolean('skipConsent'),
    enableEndSession: boolean('enableEndSession'),
    subjectType: text('subjectType'),
    scopes: text('scopes').array(),
    clientCredentialsScopes: text('clientCredentialsScopes').array().default([]),
    userId: text('userId').references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('createdAt', { withTimezone: true }),
    updatedAt: timestamp('updatedAt', { withTimezone: true }),
    name: text('name'),
    uri: text('uri'),
    icon: text('icon'),
    contacts: text('contacts').array(),
    tos: text('tos'),
    policy: text('policy'),
    softwareId: text('softwareId'),
    softwareVersion: text('softwareVersion'),
    softwareStatement: text('softwareStatement'),
    redirectUris: text('redirectUris').array().notNull(),
    postLogoutRedirectUris: text('postLogoutRedirectUris').array(),
    backchannelLogoutUri: text('backchannelLogoutUri'),
    backchannelLogoutSessionRequired: boolean('backchannelLogoutSessionRequired'),
    tokenEndpointAuthMethod: text('tokenEndpointAuthMethod'),
    applicationType: text('applicationType'),
    jwks: text('jwks'),
    jwksUri: text('jwksUri'),
    grantTypes: text('grantTypes').array(),
    responseTypes: text('responseTypes').array(),
    requirePKCE: boolean('requirePKCE'),
    dpopBoundAccessTokens: boolean('dpopBoundAccessTokens').default(false),
    referenceId: text('referenceId'),
    metadata: jsonb('metadata'),
  },
  (table) => [index('oauthClient_userId_idx').on(table.userId)],
);

export const oauthResource = puniAuth.table('oauthResource', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull().unique('oauthResource_identifier_uidx'),
  name: text('name').notNull(),
  accessTokenTtl: integer('accessTokenTtl'),
  refreshTokenTtl: integer('refreshTokenTtl'),
  signingAlgorithm: text('signingAlgorithm'),
  signingKeyId: text('signingKeyId'),
  allowedScopes: text('allowedScopes').array(),
  customClaims: jsonb('customClaims'),
  dpopBoundAccessTokensRequired: boolean('dpopBoundAccessTokensRequired').default(false),
  disabled: boolean('disabled').default(false),
  createdAt: timestamp('createdAt', { withTimezone: true }),
  updatedAt: timestamp('updatedAt', { withTimezone: true }),
  policyVersion: integer('policyVersion').default(1),
  metadata: jsonb('metadata'),
});

export const oauthClientResource = puniAuth.table(
  'oauthClientResource',
  {
    id: text('id').primaryKey(),
    clientId: text('clientId')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    resourceId: text('resourceId')
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: 'cascade' }),
    metadata: jsonb('metadata'),
    createdAt: timestamp('createdAt', { withTimezone: true }),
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

export const oauthRefreshToken = puniAuth.table(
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
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requestedUserInfoClaims').array(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    revoked: timestamp('revoked', { withTimezone: true }),
    rotatedAt: timestamp('rotatedAt', { withTimezone: true }),
    rotationReplayResponse: text('rotationReplayResponse'),
    rotationReplayExpiresAt: timestamp('rotationReplayExpiresAt', { withTimezone: true }),
    authTime: timestamp('authTime', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (table) => [
    index('oauthRefreshToken_clientId_idx').on(table.clientId),
    index('oauthRefreshToken_sessionId_idx').on(table.sessionId),
    index('oauthRefreshToken_userId_idx').on(table.userId),
    index('oauthRefreshToken_authorizationCodeId_idx').on(table.authorizationCodeId),
  ],
);

export const oauthAccessToken = puniAuth.table(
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
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requestedUserInfoClaims').array(),
    refreshId: text('refreshId').references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    revoked: timestamp('revoked', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (table) => [
    index('oauthAccessToken_clientId_idx').on(table.clientId),
    index('oauthAccessToken_sessionId_idx').on(table.sessionId),
    index('oauthAccessToken_userId_idx').on(table.userId),
    index('oauthAccessToken_authorizationCodeId_idx').on(table.authorizationCodeId),
    index('oauthAccessToken_refreshId_idx').on(table.refreshId),
  ],
);

export const oauthConsent = puniAuth.table(
  'oauthConsent',
  {
    id: text('id').primaryKey(),
    clientId: text('clientId')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    userId: text('userId').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('referenceId'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requestedUserInfoClaims').array(),
    scopes: text('scopes').array().notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('oauthConsent_clientId_idx').on(table.clientId),
    index('oauthConsent_userId_idx').on(table.userId),
  ],
);

export const oauthClientAssertion = puniAuth.table('oauthClientAssertion', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
});

export const jwks = puniAuth.table('jwks', {
  id: text('id').primaryKey(),
  publicKey: text('publicKey').notNull(),
  privateKey: text('privateKey').notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }),
  alg: text('alg'),
  crv: text('crv'),
});

export const deviceCode = puniAuth.table(
  'deviceCode',
  {
    id: text('id').primaryKey(),
    deviceCode: text('deviceCode').notNull(),
    userCode: text('userCode').notNull(),
    userId: text('userId'),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    status: text('status').notNull(),
    lastPolledAt: timestamp('lastPolledAt', { withTimezone: true }),
    pollingInterval: integer('pollingInterval'),
    clientId: text('clientId'),
    scope: text('scope'),
    resources: text('resources').array(),
    oauthClientId: text('oauthClientId'),
  },
  (table) => [
    uniqueIndex('deviceCode_deviceCode_uidx').on(table.deviceCode),
    uniqueIndex('deviceCode_userCode_uidx').on(table.userCode),
  ],
);

export const lock_row = puniAuth.table('lock_row', { id: text('id').primaryKey() });

export const principal = puniAuth.table('principal', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
});

export const agent = puniAuth.table(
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

export const grant = puniAuth.table(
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
    scopes: text('scopes').array().notNull(),
    targets: text('targets').array().notNull(),
    audience: text('audience').notNull(),
    parent: text('parent'),
    depth: integer('depth').notNull(),
    authorizedBy: text('authorizedBy'),
    asThemself: boolean('asThemself').notNull(),
    consentReference: text('consentReference'),
    version: integer('version').notNull(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    idleUntil: timestamp('idleUntil', { withTimezone: true }).notNull(),
    state: text('state').notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('lastUsedAt', { withTimezone: true }),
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

export const refresh_family = puniAuth.table(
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

export const refresh_token = puniAuth.table(
  'refresh_token',
  {
    id: text('id').primaryKey(),
    family: text('family').notNull(),
    hash: text('hash').notNull().unique('refresh_token_hash_uidx'),
    spentAt: timestamp('spentAt', { withTimezone: true }),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  },
  (table) => [index('refresh_token_family_idx').on(table.family)],
);

export const organization_domain = puniAuth.table(
  'organization_domain',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    challenge: text('challenge').notNull(),
    state: text('state').notNull(),
    missingSince: timestamp('missingSince', { withTimezone: true }),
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

export const join_policy = puniAuth.table(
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

export const join_request = puniAuth.table(
  'join_request',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    person: text('person').notNull(),
    state: text('state').notNull(),
    decidedBy: text('decidedBy'),
    decidedAt: timestamp('decidedAt', { withTimezone: true }),
  },
  (table) => [
    index('join_request_organization_idx').on(table.organization),
    uniqueIndex('join_request_open_uidx')
      .on(table.organization, table.person)
      .where(sql`${table.state} = 'open'`),
  ],
);

export const consent_choice = puniAuth.table(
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
    asThemself: boolean('asThemself').notNull(),
    scopes: text('scopes').array().notNull(),
    targets: text('targets').array().notNull(),
    lifetimeSeconds: integer('lifetimeSeconds').notNull(),
    state: text('state').notNull(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('consent_choice_session_idx').on(table.session),
    index('consent_choice_requestDigest_idx').on(table.requestDigest),
  ],
);

export const link_intent = puniAuth.table(
  'link_intent',
  {
    id: text('id').primaryKey(),
    person: text('person').notNull(),
    session: text('session'),
    connection: text('connection').notNull(),
    oauthState: text('oauthState'),
    authnRequestId: text('authnRequestId'),
    createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('link_intent_person_idx').on(table.person),
    index('link_intent_oauthState_idx').on(table.oauthState),
    index('link_intent_authnRequestId_idx').on(table.authnRequestId),
  ],
);

export const device_extension = puniAuth.table('device_extension', {
  id: text('id').primaryKey(),
  deviceCode: text('deviceCode').notNull().unique('device_extension_deviceCode_uidx'),
  agent: text('agent'),
  newAgentName: text('newAgentName'),
  organization: text('organization'),
  scopes: text('scopes').array().notNull(),
  targets: text('targets').array().notNull(),
  lifetimeSeconds: integer('lifetimeSeconds').notNull(),
  hostName: text('hostName'),
  dpopJkt: text('dpopJkt'),
  approvingSession: text('approvingSession'),
});

export const dpop_proof = puniAuth.table(
  'dpop_proof',
  {
    id: text('id').primaryKey(),
    keyThumbprint: text('keyThumbprint').notNull(),
    proofId: text('proofId').notNull(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('dpop_proof_expiresAt_idx').on(table.expiresAt),
    uniqueIndex('dpop_proof_keyThumbprint_proofId_uidx').on(table.keyThumbprint, table.proofId),
  ],
);

export const rollout = puniAuth.table('rollout', {
  id: text('id').primaryKey(),
  organization: text('organization')
    .notNull()
    .unique('rollout_organization_uidx')
    .references(() => organization.id, { onDelete: 'cascade' }),
  state: text('state').notNull().default('off'),
  graceDate: timestamp('graceDate', { withTimezone: true }),
  openingAdmin: text('openingAdmin'),
  openingConnection: text('openingConnection'),
  openingSignInAt: timestamp('openingSignInAt', { withTimezone: true }),
});

export const link_prompt = puniAuth.table(
  'link_prompt',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    person: text('person').notNull(),
    postponedAt: timestamp('postponedAt', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('link_prompt_organization_person_uidx').on(table.organization, table.person),
  ],
);

export const recovery = puniAuth.table(
  'recovery',
  {
    id: text('id').primaryKey(),
    organization: text('organization')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    owner: text('owner').notNull(),
    session: text('session').notNull(),
    openedAt: timestamp('openedAt', { withTimezone: true }).notNull(),
    endsAt: timestamp('endsAt', { withTimezone: true }).notNull(),
  },
  (table) => [index('recovery_organization_idx').on(table.organization)],
);

export const session_policy = puniAuth.table('session_policy', {
  id: text('id').primaryKey(),
  organization: text('organization')
    .notNull()
    .unique('session_policy_organization_uidx')
    .references(() => organization.id, { onDelete: 'cascade' }),
  lifetimeSeconds: integer('lifetimeSeconds').notNull(),
  idleTimeoutSeconds: integer('idleTimeoutSeconds').notNull(),
});

export const idp_certificate = puniAuth.table(
  'idp_certificate',
  {
    id: text('id').primaryKey(),
    connection: text('connection').notNull(),
    fingerprint: text('fingerprint').notNull(),
    notAfter: timestamp('notAfter', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('idp_certificate_connection_fingerprint_uidx').on(
      table.connection,
      table.fingerprint,
    ),
  ],
);

export const activity_log = puniAuth.table(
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
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (table) => [index('activity_log_organization_at_idx').on(table.organization, table.at)],
);

export const rate_counter = puniAuth.table(
  'rate_counter',
  {
    id: text('id').primaryKey(),
    keyHash: text('keyHash').notNull(),
    windowStart: timestamp('windowStart', { withTimezone: true }).notNull(),
    count: integer('count').notNull(),
  },
  (table) => [
    uniqueIndex('rate_counter_keyHash_windowStart_uidx').on(table.keyHash, table.windowStart),
  ],
);

export const sign_in_counter = puniAuth.table('sign_in_counter', {
  id: text('id').primaryKey(),
  value: integer('value').notNull(),
});

export const event = puniAuth.table(
  'event',
  {
    id: text('id').primaryKey(),
    topic: text('topic').notNull(),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    cursor: bigint('cursor', { mode: 'number' }).notNull().unique('event_cursor_uidx'),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('event_at_idx').on(table.at),
    uniqueIndex('event_topic_sequence_uidx').on(table.topic, table.sequence),
  ],
);

export const feed_topic = puniAuth.table('feed_topic', {
  id: text('id').primaryKey(),
  topic: text('topic').notNull().unique('feed_topic_topic_uidx'),
  lastSequence: bigint('lastSequence', { mode: 'number' }).notNull(),
  lastPrunedSequence: bigint('lastPrunedSequence', { mode: 'number' }).notNull().default(0),
});

export const feed_cursor = puniAuth.table('feed_cursor', {
  id: text('id').primaryKey(),
  lastCursor: bigint('lastCursor', { mode: 'number' }).notNull(),
  lastPrunedCursor: bigint('lastPrunedCursor', { mode: 'number' }).notNull().default(0),
});

export const rateLimit = puniAuth.table('rateLimit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique('rateLimit_key_uidx'),
  count: integer('count').notNull(),
  lastRequest: bigint('lastRequest', { mode: 'number' }).notNull(),
});

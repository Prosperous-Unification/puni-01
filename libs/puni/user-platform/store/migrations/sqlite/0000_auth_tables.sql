CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`providerId` text NOT NULL,
	`userId` text NOT NULL,
	`accessToken` text,
	`refreshToken` text,
	`idToken` text,
	`accessTokenExpiresAt` integer,
	`refreshTokenExpiresAt` integer,
	`scope` text,
	`password` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`userId`);--> statement-breakpoint
CREATE UNIQUE INDEX `account_providerId_accountId_uidx` ON `account` (`providerId`,`accountId`);--> statement-breakpoint
CREATE TABLE `activity_log` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`actorKind` text NOT NULL,
	`actorId` text,
	`session` text,
	`action` text NOT NULL,
	`target` text NOT NULL,
	`summary` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `activity_log_organization_at_idx` ON `activity_log` (`organization`,`at`);--> statement-breakpoint
CREATE TABLE `agent` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`organization` text NOT NULL,
	`owner` text,
	`blueprint` text,
	`implicitPerson` text,
	`implicitClient` text
);
--> statement-breakpoint
CREATE INDEX `agent_owner_idx` ON `agent` (`owner`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_implicit_uidx` ON `agent` (`implicitPerson`,`implicitClient`,`organization`);--> statement-breakpoint
CREATE TABLE `consent_choice` (
	`id` text PRIMARY KEY NOT NULL,
	`person` text NOT NULL,
	`client` text NOT NULL,
	`session` text NOT NULL,
	`requestDigest` text NOT NULL,
	`organization` text NOT NULL,
	`agent` text,
	`newAgentName` text,
	`asThemself` integer NOT NULL,
	`scopes` text NOT NULL,
	`targets` text NOT NULL,
	`lifetimeSeconds` integer NOT NULL,
	`state` text NOT NULL,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `consent_choice_session_idx` ON `consent_choice` (`session`);--> statement-breakpoint
CREATE INDEX `consent_choice_requestDigest_idx` ON `consent_choice` (`requestDigest`);--> statement-breakpoint
CREATE TABLE `deviceCode` (
	`id` text PRIMARY KEY NOT NULL,
	`deviceCode` text NOT NULL,
	`userCode` text NOT NULL,
	`userId` text,
	`expiresAt` integer NOT NULL,
	`status` text NOT NULL,
	`lastPolledAt` integer,
	`pollingInterval` integer,
	`clientId` text,
	`scope` text,
	`resources` text,
	`oauthClientId` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deviceCode_deviceCode_uidx` ON `deviceCode` (`deviceCode`);--> statement-breakpoint
CREATE UNIQUE INDEX `deviceCode_userCode_uidx` ON `deviceCode` (`userCode`);--> statement-breakpoint
CREATE TABLE `device_extension` (
	`id` text PRIMARY KEY NOT NULL,
	`deviceCode` text NOT NULL,
	`agent` text,
	`newAgentName` text,
	`organization` text,
	`scopes` text NOT NULL,
	`targets` text NOT NULL,
	`lifetimeSeconds` integer NOT NULL,
	`hostName` text,
	`dpopJkt` text,
	`approvingSession` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `device_extension_deviceCode_uidx` ON `device_extension` (`deviceCode`);--> statement-breakpoint
CREATE TABLE `dpop_proof` (
	`id` text PRIMARY KEY NOT NULL,
	`keyThumbprint` text NOT NULL,
	`proofId` text NOT NULL,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `dpop_proof_expiresAt_idx` ON `dpop_proof` (`expiresAt`);--> statement-breakpoint
CREATE UNIQUE INDEX `dpop_proof_keyThumbprint_proofId_uidx` ON `dpop_proof` (`keyThumbprint`,`proofId`);--> statement-breakpoint
CREATE TABLE `event` (
	`id` text PRIMARY KEY NOT NULL,
	`topic` text NOT NULL,
	`sequence` integer NOT NULL,
	`cursor` integer NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `event_cursor_uidx` ON `event` (`cursor`);--> statement-breakpoint
CREATE INDEX `event_at_idx` ON `event` (`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `event_topic_sequence_uidx` ON `event` (`topic`,`sequence`);--> statement-breakpoint
CREATE TABLE `feed_cursor` (
	`id` text PRIMARY KEY NOT NULL,
	`lastCursor` integer NOT NULL,
	`lastPrunedCursor` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `feed_topic` (
	`id` text PRIMARY KEY NOT NULL,
	`topic` text NOT NULL,
	`lastSequence` integer NOT NULL,
	`lastPrunedSequence` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feed_topic_topic_uidx` ON `feed_topic` (`topic`);--> statement-breakpoint
CREATE TABLE `grant` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`organization` text NOT NULL,
	`person` text NOT NULL,
	`session` text,
	`agent` text,
	`client` text,
	`ssoConnection` text,
	`scopes` text NOT NULL,
	`targets` text NOT NULL,
	`audience` text NOT NULL,
	`parent` text,
	`depth` integer NOT NULL,
	`authorizedBy` text,
	`asThemself` integer NOT NULL,
	`consentReference` text,
	`version` integer NOT NULL,
	`expiresAt` integer NOT NULL,
	`idleUntil` integer NOT NULL,
	`state` text NOT NULL,
	`createdAt` integer NOT NULL,
	`lastUsedAt` integer
);
--> statement-breakpoint
CREATE INDEX `grant_organization_idx` ON `grant` (`organization`);--> statement-breakpoint
CREATE INDEX `grant_person_idx` ON `grant` (`person`);--> statement-breakpoint
CREATE INDEX `grant_session_idx` ON `grant` (`session`);--> statement-breakpoint
CREATE INDEX `grant_agent_idx` ON `grant` (`agent`);--> statement-breakpoint
CREATE INDEX `grant_parent_idx` ON `grant` (`parent`);--> statement-breakpoint
CREATE UNIQUE INDEX `grant_active_self_uidx` ON `grant` (`session`,`organization`) WHERE "grant"."kind" = 'self' and "grant"."state" = 'active';--> statement-breakpoint
CREATE TABLE `idp_certificate` (
	`id` text PRIMARY KEY NOT NULL,
	`connection` text NOT NULL,
	`fingerprint` text NOT NULL,
	`notAfter` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idp_certificate_connection_fingerprint_uidx` ON `idp_certificate` (`connection`,`fingerprint`);--> statement-breakpoint
CREATE TABLE `invitation` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`email` text NOT NULL,
	`role` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`inviterId` text NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inviterId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `invitation_organizationId_idx` ON `invitation` (`organizationId`);--> statement-breakpoint
CREATE INDEX `invitation_email_idx` ON `invitation` (`email`);--> statement-breakpoint
CREATE TABLE `join_policy` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`domain` text NOT NULL,
	`mode` text NOT NULL,
	`defaultRole` text,
	FOREIGN KEY (`organization`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `join_policy_organization_domain_uidx` ON `join_policy` (`organization`,`domain`);--> statement-breakpoint
CREATE TABLE `join_request` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`person` text NOT NULL,
	`state` text NOT NULL,
	`decidedBy` text,
	`decidedAt` integer,
	FOREIGN KEY (`organization`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `join_request_organization_idx` ON `join_request` (`organization`);--> statement-breakpoint
CREATE UNIQUE INDEX `join_request_open_uidx` ON `join_request` (`organization`,`person`) WHERE "join_request"."state" = 'open';--> statement-breakpoint
CREATE TABLE `jwks` (
	`id` text PRIMARY KEY NOT NULL,
	`publicKey` text NOT NULL,
	`privateKey` text NOT NULL,
	`createdAt` integer NOT NULL,
	`expiresAt` integer,
	`alg` text,
	`crv` text
);
--> statement-breakpoint
CREATE TABLE `link_intent` (
	`id` text PRIMARY KEY NOT NULL,
	`person` text NOT NULL,
	`session` text,
	`connection` text NOT NULL,
	`oauthState` text,
	`authnRequestId` text,
	`createdAt` integer NOT NULL,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `link_intent_person_idx` ON `link_intent` (`person`);--> statement-breakpoint
CREATE INDEX `link_intent_oauthState_idx` ON `link_intent` (`oauthState`);--> statement-breakpoint
CREATE INDEX `link_intent_authnRequestId_idx` ON `link_intent` (`authnRequestId`);--> statement-breakpoint
CREATE TABLE `link_prompt` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`person` text NOT NULL,
	`postponedAt` integer NOT NULL,
	FOREIGN KEY (`organization`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `link_prompt_organization_person_uidx` ON `link_prompt` (`organization`,`person`);--> statement-breakpoint
CREATE TABLE `lock_row` (
	`id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `member` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`userId` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `member_organizationId_idx` ON `member` (`organizationId`);--> statement-breakpoint
CREATE INDEX `member_userId_idx` ON `member` (`userId`);--> statement-breakpoint
CREATE UNIQUE INDEX `member_organizationId_userId_uidx` ON `member` (`organizationId`,`userId`);--> statement-breakpoint
CREATE TABLE `oauthAccessToken` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`clientId` text NOT NULL,
	`sessionId` text,
	`userId` text,
	`referenceId` text,
	`authorizationCodeId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`refreshId` text,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`revoked` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sessionId`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`refreshId`) REFERENCES `oauthRefreshToken`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthAccessToken_token_uidx` ON `oauthAccessToken` (`token`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_clientId_idx` ON `oauthAccessToken` (`clientId`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_sessionId_idx` ON `oauthAccessToken` (`sessionId`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_userId_idx` ON `oauthAccessToken` (`userId`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_authorizationCodeId_idx` ON `oauthAccessToken` (`authorizationCodeId`);--> statement-breakpoint
CREATE INDEX `oauthAccessToken_refreshId_idx` ON `oauthAccessToken` (`refreshId`);--> statement-breakpoint
CREATE TABLE `oauthClient` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`clientSecret` text,
	`clientDiscoveryId` text,
	`disabled` integer DEFAULT false,
	`skipConsent` integer,
	`enableEndSession` integer,
	`subjectType` text,
	`scopes` text,
	`clientCredentialsScopes` text DEFAULT '[]',
	`userId` text,
	`createdAt` integer,
	`updatedAt` integer,
	`name` text,
	`uri` text,
	`icon` text,
	`contacts` text,
	`tos` text,
	`policy` text,
	`softwareId` text,
	`softwareVersion` text,
	`softwareStatement` text,
	`redirectUris` text NOT NULL,
	`postLogoutRedirectUris` text,
	`backchannelLogoutUri` text,
	`backchannelLogoutSessionRequired` integer,
	`tokenEndpointAuthMethod` text,
	`applicationType` text,
	`jwks` text,
	`jwksUri` text,
	`grantTypes` text,
	`responseTypes` text,
	`requirePKCE` integer,
	`dpopBoundAccessTokens` integer DEFAULT false,
	`referenceId` text,
	`metadata` text,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthClient_clientId_uidx` ON `oauthClient` (`clientId`);--> statement-breakpoint
CREATE INDEX `oauthClient_userId_idx` ON `oauthClient` (`userId`);--> statement-breakpoint
CREATE TABLE `oauthClientAssertion` (
	`id` text PRIMARY KEY NOT NULL,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `oauthClientResource` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`resourceId` text NOT NULL,
	`metadata` text,
	`createdAt` integer,
	FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resourceId`) REFERENCES `oauthResource`(`identifier`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `oauthClientResource_clientId_idx` ON `oauthClientResource` (`clientId`);--> statement-breakpoint
CREATE INDEX `oauthClientResource_resourceId_idx` ON `oauthClientResource` (`resourceId`);--> statement-breakpoint
CREATE UNIQUE INDEX `oauthClientResource_clientId_resourceId_uidx` ON `oauthClientResource` (`clientId`,`resourceId`);--> statement-breakpoint
CREATE TABLE `oauthConsent` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`userId` text,
	`referenceId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`scopes` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `oauthConsent_clientId_idx` ON `oauthConsent` (`clientId`);--> statement-breakpoint
CREATE INDEX `oauthConsent_userId_idx` ON `oauthConsent` (`userId`);--> statement-breakpoint
CREATE TABLE `oauthRefreshToken` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`clientId` text NOT NULL,
	`sessionId` text,
	`userId` text NOT NULL,
	`referenceId` text,
	`authorizationCodeId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`revoked` integer,
	`rotatedAt` integer,
	`rotationReplayResponse` text,
	`rotationReplayExpiresAt` integer,
	`authTime` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`clientId`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sessionId`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthRefreshToken_token_uidx` ON `oauthRefreshToken` (`token`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_clientId_idx` ON `oauthRefreshToken` (`clientId`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_sessionId_idx` ON `oauthRefreshToken` (`sessionId`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_userId_idx` ON `oauthRefreshToken` (`userId`);--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_authorizationCodeId_idx` ON `oauthRefreshToken` (`authorizationCodeId`);--> statement-breakpoint
CREATE TABLE `oauthResource` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`name` text NOT NULL,
	`accessTokenTtl` integer,
	`refreshTokenTtl` integer,
	`signingAlgorithm` text,
	`signingKeyId` text,
	`allowedScopes` text,
	`customClaims` text,
	`dpopBoundAccessTokensRequired` integer DEFAULT false,
	`disabled` integer DEFAULT false,
	`createdAt` integer,
	`updatedAt` integer,
	`policyVersion` integer DEFAULT 1,
	`metadata` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthResource_identifier_uidx` ON `oauthResource` (`identifier`);--> statement-breakpoint
CREATE TABLE `organization` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`logo` text,
	`createdAt` integer NOT NULL,
	`metadata` text,
	`dcrAllowed` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_slug_uidx` ON `organization` (`slug`);--> statement-breakpoint
CREATE TABLE `organization_domain` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`domain` text NOT NULL,
	`challenge` text NOT NULL,
	`state` text NOT NULL,
	`missingSince` integer,
	`discoveryConnection` text,
	FOREIGN KEY (`organization`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_domain_organization_domain_uidx` ON `organization_domain` (`organization`,`domain`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_domain_verified_uidx` ON `organization_domain` (`domain`) WHERE "organization_domain"."state" = 'verified';--> statement-breakpoint
CREATE TABLE `passkey` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text,
	`publicKey` text NOT NULL,
	`userId` text NOT NULL,
	`credentialID` text NOT NULL,
	`counter` integer NOT NULL,
	`deviceType` text NOT NULL,
	`backedUp` integer NOT NULL,
	`transports` text,
	`createdAt` integer,
	`aaguid` text,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `passkey_userId_idx` ON `passkey` (`userId`);--> statement-breakpoint
CREATE INDEX `passkey_credentialID_idx` ON `passkey` (`credentialID`);--> statement-breakpoint
CREATE TABLE `principal` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rateLimit` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`count` integer NOT NULL,
	`lastRequest` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rateLimit_key_uidx` ON `rateLimit` (`key`);--> statement-breakpoint
CREATE TABLE `rate_counter` (
	`id` text PRIMARY KEY NOT NULL,
	`keyHash` text NOT NULL,
	`windowStart` integer NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rate_counter_keyHash_windowStart_uidx` ON `rate_counter` (`keyHash`,`windowStart`);--> statement-breakpoint
CREATE TABLE `recovery` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`owner` text NOT NULL,
	`session` text NOT NULL,
	`openedAt` integer NOT NULL,
	`endsAt` integer NOT NULL,
	FOREIGN KEY (`organization`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `recovery_organization_idx` ON `recovery` (`organization`);--> statement-breakpoint
CREATE TABLE `refresh_family` (
	`id` text PRIMARY KEY NOT NULL,
	`grant` text NOT NULL,
	`keyThumbprint` text,
	`codeHash` text,
	`state` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `refresh_family_grant_idx` ON `refresh_family` (`grant`);--> statement-breakpoint
CREATE INDEX `refresh_family_codeHash_idx` ON `refresh_family` (`codeHash`);--> statement-breakpoint
CREATE TABLE `refresh_token` (
	`id` text PRIMARY KEY NOT NULL,
	`family` text NOT NULL,
	`hash` text NOT NULL,
	`spentAt` integer,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `refresh_token_hash_uidx` ON `refresh_token` (`hash`);--> statement-breakpoint
CREATE INDEX `refresh_token_family_idx` ON `refresh_token` (`family`);--> statement-breakpoint
CREATE TABLE `rollout` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`state` text DEFAULT 'off' NOT NULL,
	`graceDate` integer,
	`openingAdmin` text,
	`openingConnection` text,
	`openingSignInAt` integer,
	FOREIGN KEY (`organization`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rollout_organization_uidx` ON `rollout` (`organization`);--> statement-breakpoint
CREATE TABLE `scimConnectionBinding` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionId` text NOT NULL,
	`connectionKey` text NOT NULL,
	`provisioningDomainId` text NOT NULL,
	`createdAt` integer NOT NULL,
	`decommissionedAt` integer,
	`decommissionStatus` text DEFAULT 'active' NOT NULL,
	`decommissionCursorUserId` text,
	`decommissionReconciledUserCount` integer DEFAULT 0 NOT NULL,
	`decommissionBatchCount` integer DEFAULT 0 NOT NULL,
	`decommissionRevision` integer DEFAULT 0 NOT NULL,
	`decommissionCompletedAt` integer,
	`decommissionLeaseId` text,
	`decommissionLeaseExpiresAt` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimConnectionBinding_connectionKey_uidx` ON `scimConnectionBinding` (`connectionKey`);--> statement-breakpoint
CREATE INDEX `scimConnectionBinding_connectionId_idx` ON `scimConnectionBinding` (`connectionId`);--> statement-breakpoint
CREATE TABLE `scimGroup` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionId` text NOT NULL,
	`provisioningDomainId` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`displayName` text NOT NULL,
	`displayNameKey` text NOT NULL,
	`externalId` text,
	`externalIdKey` text,
	`orderKey` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimGroup_displayNameKey_uidx` ON `scimGroup` (`displayNameKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `scimGroup_externalIdKey_uidx` ON `scimGroup` (`externalIdKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `scimGroup_orderKey_uidx` ON `scimGroup` (`orderKey`);--> statement-breakpoint
CREATE INDEX `scimGroup_connectionId_idx` ON `scimGroup` (`connectionId`);--> statement-breakpoint
CREATE INDEX `scimGroup_provisioningDomainId_idx` ON `scimGroup` (`provisioningDomainId`);--> statement-breakpoint
CREATE TABLE `scimGroupMember` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionId` text NOT NULL,
	`groupId` text NOT NULL,
	`scimUserId` text NOT NULL,
	`membershipKey` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`groupId`) REFERENCES `scimGroup`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`scimUserId`) REFERENCES `scimUser`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimGroupMember_membershipKey_uidx` ON `scimGroupMember` (`membershipKey`);--> statement-breakpoint
CREATE INDEX `scimGroupMember_connectionId_idx` ON `scimGroupMember` (`connectionId`);--> statement-breakpoint
CREATE INDEX `scimGroupMember_groupId_idx` ON `scimGroupMember` (`groupId`);--> statement-breakpoint
CREATE INDEX `scimGroupMember_scimUserId_idx` ON `scimGroupMember` (`scimUserId`);--> statement-breakpoint
CREATE TABLE `scimIdentityTombstone` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionId` text NOT NULL,
	`provisioningDomainId` text NOT NULL,
	`externalId` text NOT NULL,
	`externalIdKey` text NOT NULL,
	`userId` text NOT NULL,
	`profile` text NOT NULL,
	`deletedAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimIdentityTombstone_externalIdKey_uidx` ON `scimIdentityTombstone` (`externalIdKey`);--> statement-breakpoint
CREATE INDEX `scimIdentityTombstone_connectionId_idx` ON `scimIdentityTombstone` (`connectionId`);--> statement-breakpoint
CREATE INDEX `scimIdentityTombstone_provisioningDomainId_idx` ON `scimIdentityTombstone` (`provisioningDomainId`);--> statement-breakpoint
CREATE INDEX `scimIdentityTombstone_userId_idx` ON `scimIdentityTombstone` (`userId`);--> statement-breakpoint
CREATE TABLE `scimManagedConnection` (
	`id` text PRIMARY KEY NOT NULL,
	`creationRequestId` text NOT NULL,
	`connectionId` text NOT NULL,
	`provisioningDomainId` text NOT NULL,
	`status` text NOT NULL,
	`revision` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`createdBy` text NOT NULL,
	`decommissionStartedAt` integer,
	`decommissionStartedBy` text,
	`decommissionedAt` integer,
	`decommissionedBy` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimManagedConnection_creationRequestId_uidx` ON `scimManagedConnection` (`creationRequestId`);--> statement-breakpoint
CREATE UNIQUE INDEX `scimManagedConnection_connectionId_uidx` ON `scimManagedConnection` (`connectionId`);--> statement-breakpoint
CREATE INDEX `scimManagedConnection_provisioningDomainId_idx` ON `scimManagedConnection` (`provisioningDomainId`);--> statement-breakpoint
CREATE TABLE `scimManagedConnectionEvent` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionRecordId` text NOT NULL,
	`eventKey` text NOT NULL,
	`sequence` integer NOT NULL,
	`type` text NOT NULL,
	`actorId` text NOT NULL,
	`credentialId` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`connectionRecordId`) REFERENCES `scimManagedConnection`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimManagedConnectionEvent_eventKey_uidx` ON `scimManagedConnectionEvent` (`eventKey`);--> statement-breakpoint
CREATE INDEX `scimManagedConnectionEvent_connectionRecordId_idx` ON `scimManagedConnectionEvent` (`connectionRecordId`);--> statement-breakpoint
CREATE TABLE `scimManagedCredential` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionRecordId` text NOT NULL,
	`credentialId` text NOT NULL,
	`tokenDigest` text NOT NULL,
	`hashVersion` text NOT NULL,
	`activeSlotKey` text NOT NULL,
	`status` text NOT NULL,
	`serializedScopes` text NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`createdBy` text NOT NULL,
	`lastUsedAt` integer,
	`revokedAt` integer,
	`revokedBy` text,
	`decommissionedAt` integer,
	FOREIGN KEY (`connectionRecordId`) REFERENCES `scimManagedConnection`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimManagedCredential_credentialId_uidx` ON `scimManagedCredential` (`credentialId`);--> statement-breakpoint
CREATE UNIQUE INDEX `scimManagedCredential_activeSlotKey_uidx` ON `scimManagedCredential` (`activeSlotKey`);--> statement-breakpoint
CREATE INDEX `scimManagedCredential_connectionRecordId_idx` ON `scimManagedCredential` (`connectionRecordId`);--> statement-breakpoint
CREATE TABLE `scimProjectionGrant` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionId` text NOT NULL,
	`provisioningDomainId` text NOT NULL,
	`scimUserId` text NOT NULL,
	`userId` text NOT NULL,
	`sourceKind` text NOT NULL,
	`sourceId` text NOT NULL,
	`sourceValue` text,
	`role` text NOT NULL,
	`grantKey` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`scimUserId`) REFERENCES `scimUser`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimProjectionGrant_grantKey_uidx` ON `scimProjectionGrant` (`grantKey`);--> statement-breakpoint
CREATE INDEX `scimProjectionGrant_connectionId_idx` ON `scimProjectionGrant` (`connectionId`);--> statement-breakpoint
CREATE INDEX `scimProjectionGrant_provisioningDomainId_idx` ON `scimProjectionGrant` (`provisioningDomainId`);--> statement-breakpoint
CREATE INDEX `scimProjectionGrant_scimUserId_idx` ON `scimProjectionGrant` (`scimUserId`);--> statement-breakpoint
CREATE INDEX `scimProjectionGrant_userId_idx` ON `scimProjectionGrant` (`userId`);--> statement-breakpoint
CREATE TABLE `scimSubject` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`profileSourceId` text,
	`revision` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimSubject_userId_uidx` ON `scimSubject` (`userId`);--> statement-breakpoint
CREATE INDEX `scimSubject_profileSourceId_idx` ON `scimSubject` (`profileSourceId`);--> statement-breakpoint
CREATE TABLE `scimUser` (
	`id` text PRIMARY KEY NOT NULL,
	`connectionId` text NOT NULL,
	`provisioningDomainId` text NOT NULL,
	`userId` text NOT NULL,
	`connectionUserKey` text NOT NULL,
	`userName` text NOT NULL,
	`userNameKey` text NOT NULL,
	`primaryEmail` text NOT NULL,
	`workEmailValueIndex` text NOT NULL,
	`emailValueIndex` text NOT NULL,
	`displayName` text NOT NULL,
	`formattedName` text NOT NULL,
	`givenName` text,
	`familyName` text,
	`serializedEmails` text NOT NULL,
	`serializedAttributes` text,
	`externalId` text,
	`externalIdKey` text,
	`active` integer NOT NULL,
	`orderKey` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scimUser_connectionUserKey_uidx` ON `scimUser` (`connectionUserKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `scimUser_userNameKey_uidx` ON `scimUser` (`userNameKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `scimUser_externalIdKey_uidx` ON `scimUser` (`externalIdKey`);--> statement-breakpoint
CREATE UNIQUE INDEX `scimUser_orderKey_uidx` ON `scimUser` (`orderKey`);--> statement-breakpoint
CREATE INDEX `scimUser_connectionId_idx` ON `scimUser` (`connectionId`);--> statement-breakpoint
CREATE INDEX `scimUser_provisioningDomainId_idx` ON `scimUser` (`provisioningDomainId`);--> statement-breakpoint
CREATE INDEX `scimUser_userId_idx` ON `scimUser` (`userId`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expiresAt` integer NOT NULL,
	`token` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`ipAddress` text,
	`userAgent` text,
	`userId` text NOT NULL,
	`activeOrganizationId` text,
	`ssoConnection` text,
	`signInMethod` text,
	`signInProviderId` text,
	`signInAccountId` text,
	`reauthenticatedAt` integer,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_uidx` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`userId`);--> statement-breakpoint
CREATE TABLE `session_policy` (
	`id` text PRIMARY KEY NOT NULL,
	`organization` text NOT NULL,
	`lifetimeSeconds` integer NOT NULL,
	`idleTimeoutSeconds` integer NOT NULL,
	FOREIGN KEY (`organization`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_policy_organization_uidx` ON `session_policy` (`organization`);--> statement-breakpoint
CREATE TABLE `sign_in_counter` (
	`id` text PRIMARY KEY NOT NULL,
	`value` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ssoProvider` (
	`id` text PRIMARY KEY NOT NULL,
	`issuer` text NOT NULL,
	`oidcConfig` text,
	`samlConfig` text,
	`userId` text NOT NULL,
	`providerId` text NOT NULL,
	`organizationId` text,
	`domain` text NOT NULL,
	`domainVerified` integer,
	`externalIdClaim` text,
	`scimConnection` text,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ssoProvider_providerId_uidx` ON `ssoProvider` (`providerId`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`emailVerified` integer DEFAULT false NOT NULL,
	`image` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`signInsEnded` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_uidx` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);
CREATE SCHEMA "puni_auth";
--> statement-breakpoint
CREATE TABLE "puni_auth"."account" (
	"id" text PRIMARY KEY NOT NULL,
	"accountId" text NOT NULL,
	"providerId" text NOT NULL,
	"userId" text NOT NULL,
	"accessToken" text,
	"refreshToken" text,
	"idToken" text,
	"accessTokenExpiresAt" timestamp with time zone,
	"refreshTokenExpiresAt" timestamp with time zone,
	"scope" text,
	"password" text,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."activity_log" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"actorKind" text NOT NULL,
	"actorId" text,
	"session" text,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"summary" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."agent" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"organization" text NOT NULL,
	"owner" text,
	"blueprint" text,
	"implicitPerson" text,
	"implicitClient" text
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."consent_choice" (
	"id" text PRIMARY KEY NOT NULL,
	"person" text NOT NULL,
	"client" text NOT NULL,
	"session" text NOT NULL,
	"requestDigest" text NOT NULL,
	"organization" text NOT NULL,
	"agent" text,
	"newAgentName" text,
	"asThemself" boolean NOT NULL,
	"scopes" text[] NOT NULL,
	"targets" text[] NOT NULL,
	"lifetimeSeconds" integer NOT NULL,
	"state" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."deviceCode" (
	"id" text PRIMARY KEY NOT NULL,
	"deviceCode" text NOT NULL,
	"userCode" text NOT NULL,
	"userId" text,
	"expiresAt" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"lastPolledAt" timestamp with time zone,
	"pollingInterval" integer,
	"clientId" text,
	"scope" text,
	"resources" text[],
	"oauthClientId" text
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."device_extension" (
	"id" text PRIMARY KEY NOT NULL,
	"deviceCode" text NOT NULL,
	"agent" text,
	"newAgentName" text,
	"organization" text,
	"scopes" text[] NOT NULL,
	"targets" text[] NOT NULL,
	"lifetimeSeconds" integer NOT NULL,
	"hostName" text,
	"dpopJkt" text,
	"approvingSession" text,
	CONSTRAINT "device_extension_deviceCode_uidx" UNIQUE("deviceCode")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."dpop_proof" (
	"id" text PRIMARY KEY NOT NULL,
	"keyThumbprint" text NOT NULL,
	"proofId" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."event" (
	"id" text PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"sequence" bigint NOT NULL,
	"cursor" bigint NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "event_cursor_uidx" UNIQUE("cursor")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."feed_cursor" (
	"id" text PRIMARY KEY NOT NULL,
	"lastCursor" bigint NOT NULL,
	"lastPrunedCursor" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."feed_topic" (
	"id" text PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"lastSequence" bigint NOT NULL,
	"lastPrunedSequence" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "feed_topic_topic_uidx" UNIQUE("topic")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."grant" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"organization" text NOT NULL,
	"person" text NOT NULL,
	"session" text,
	"agent" text,
	"client" text,
	"ssoConnection" text,
	"scopes" text[] NOT NULL,
	"targets" text[] NOT NULL,
	"audience" text NOT NULL,
	"parent" text,
	"depth" integer NOT NULL,
	"authorizedBy" text,
	"asThemself" boolean NOT NULL,
	"consentReference" text,
	"version" integer NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"idleUntil" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"lastUsedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."idp_certificate" (
	"id" text PRIMARY KEY NOT NULL,
	"connection" text NOT NULL,
	"fingerprint" text NOT NULL,
	"notAfter" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organizationId" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"inviterId" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."join_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"domain" text NOT NULL,
	"mode" text NOT NULL,
	"defaultRole" text
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."join_request" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"person" text NOT NULL,
	"state" text NOT NULL,
	"decidedBy" text,
	"decidedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."jwks" (
	"id" text PRIMARY KEY NOT NULL,
	"publicKey" text NOT NULL,
	"privateKey" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"expiresAt" timestamp with time zone,
	"alg" text,
	"crv" text
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."link_intent" (
	"id" text PRIMARY KEY NOT NULL,
	"person" text NOT NULL,
	"session" text,
	"connection" text NOT NULL,
	"oauthState" text,
	"authnRequestId" text,
	"createdAt" timestamp with time zone NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."link_prompt" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"person" text NOT NULL,
	"postponedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."lock_row" (
	"id" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."member" (
	"id" text PRIMARY KEY NOT NULL,
	"organizationId" text NOT NULL,
	"userId" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"createdAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."oauthAccessToken" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"clientId" text NOT NULL,
	"sessionId" text,
	"userId" text,
	"referenceId" text,
	"authorizationCodeId" text,
	"resources" text[],
	"requestedUserInfoClaims" text[],
	"refreshId" text,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"revoked" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauthAccessToken_token_uidx" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."oauthClient" (
	"id" text PRIMARY KEY NOT NULL,
	"clientId" text NOT NULL,
	"clientSecret" text,
	"clientDiscoveryId" text,
	"disabled" boolean DEFAULT false,
	"skipConsent" boolean,
	"enableEndSession" boolean,
	"subjectType" text,
	"scopes" text[],
	"clientCredentialsScopes" text[] DEFAULT '{}',
	"userId" text,
	"createdAt" timestamp with time zone,
	"updatedAt" timestamp with time zone,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"softwareId" text,
	"softwareVersion" text,
	"softwareStatement" text,
	"redirectUris" text[] NOT NULL,
	"postLogoutRedirectUris" text[],
	"backchannelLogoutUri" text,
	"backchannelLogoutSessionRequired" boolean,
	"tokenEndpointAuthMethod" text,
	"applicationType" text,
	"jwks" text,
	"jwksUri" text,
	"grantTypes" text[],
	"responseTypes" text[],
	"requirePKCE" boolean,
	"dpopBoundAccessTokens" boolean DEFAULT false,
	"referenceId" text,
	"metadata" jsonb,
	CONSTRAINT "oauthClient_clientId_uidx" UNIQUE("clientId")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."oauthClientAssertion" (
	"id" text PRIMARY KEY NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."oauthClientResource" (
	"id" text PRIMARY KEY NOT NULL,
	"clientId" text NOT NULL,
	"resourceId" text NOT NULL,
	"metadata" jsonb,
	"createdAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."oauthConsent" (
	"id" text PRIMARY KEY NOT NULL,
	"clientId" text NOT NULL,
	"userId" text,
	"referenceId" text,
	"resources" text[],
	"requestedUserInfoClaims" text[],
	"scopes" text[] NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."oauthRefreshToken" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"clientId" text NOT NULL,
	"sessionId" text,
	"userId" text NOT NULL,
	"referenceId" text,
	"authorizationCodeId" text,
	"resources" text[],
	"requestedUserInfoClaims" text[],
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"revoked" timestamp with time zone,
	"rotatedAt" timestamp with time zone,
	"rotationReplayResponse" text,
	"rotationReplayExpiresAt" timestamp with time zone,
	"authTime" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauthRefreshToken_token_uidx" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."oauthResource" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"accessTokenTtl" integer,
	"refreshTokenTtl" integer,
	"signingAlgorithm" text,
	"signingKeyId" text,
	"allowedScopes" text[],
	"customClaims" jsonb,
	"dpopBoundAccessTokensRequired" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"createdAt" timestamp with time zone,
	"updatedAt" timestamp with time zone,
	"policyVersion" integer DEFAULT 1,
	"metadata" jsonb,
	CONSTRAINT "oauthResource_identifier_uidx" UNIQUE("identifier")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"createdAt" timestamp with time zone NOT NULL,
	"metadata" text,
	"dcrAllowed" boolean DEFAULT true NOT NULL,
	CONSTRAINT "organization_slug_uidx" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."organization_domain" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"domain" text NOT NULL,
	"challenge" text NOT NULL,
	"state" text NOT NULL,
	"missingSince" timestamp with time zone,
	"discoveryConnection" text
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."passkey" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"publicKey" text NOT NULL,
	"userId" text NOT NULL,
	"credentialID" text NOT NULL,
	"counter" integer NOT NULL,
	"deviceType" text NOT NULL,
	"backedUp" boolean NOT NULL,
	"transports" text,
	"createdAt" timestamp with time zone,
	"aaguid" text
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."principal" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."rateLimit" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"lastRequest" bigint NOT NULL,
	CONSTRAINT "rateLimit_key_uidx" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."rate_counter" (
	"id" text PRIMARY KEY NOT NULL,
	"keyHash" text NOT NULL,
	"windowStart" timestamp with time zone NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."recovery" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"owner" text NOT NULL,
	"session" text NOT NULL,
	"openedAt" timestamp with time zone NOT NULL,
	"endsAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."refresh_family" (
	"id" text PRIMARY KEY NOT NULL,
	"grant" text NOT NULL,
	"keyThumbprint" text,
	"codeHash" text,
	"state" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."refresh_token" (
	"id" text PRIMARY KEY NOT NULL,
	"family" text NOT NULL,
	"hash" text NOT NULL,
	"spentAt" timestamp with time zone,
	"expiresAt" timestamp with time zone NOT NULL,
	CONSTRAINT "refresh_token_hash_uidx" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."rollout" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"state" text DEFAULT 'off' NOT NULL,
	"graceDate" timestamp with time zone,
	"openingAdmin" text,
	"openingConnection" text,
	"openingSignInAt" timestamp with time zone,
	CONSTRAINT "rollout_organization_uidx" UNIQUE("organization")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimConnectionBinding" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionId" text NOT NULL,
	"connectionKey" text NOT NULL,
	"provisioningDomainId" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"decommissionedAt" timestamp with time zone,
	"decommissionStatus" text DEFAULT 'active' NOT NULL,
	"decommissionCursorUserId" text,
	"decommissionReconciledUserCount" integer DEFAULT 0 NOT NULL,
	"decommissionBatchCount" integer DEFAULT 0 NOT NULL,
	"decommissionRevision" integer DEFAULT 0 NOT NULL,
	"decommissionCompletedAt" timestamp with time zone,
	"decommissionLeaseId" text,
	"decommissionLeaseExpiresAt" timestamp with time zone,
	CONSTRAINT "scimConnectionBinding_connectionKey_uidx" UNIQUE("connectionKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimGroup" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionId" text NOT NULL,
	"provisioningDomainId" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"displayName" text NOT NULL,
	"displayNameKey" text NOT NULL,
	"externalId" text,
	"externalIdKey" text,
	"orderKey" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "scimGroup_displayNameKey_uidx" UNIQUE("displayNameKey"),
	CONSTRAINT "scimGroup_externalIdKey_uidx" UNIQUE("externalIdKey"),
	CONSTRAINT "scimGroup_orderKey_uidx" UNIQUE("orderKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimGroupMember" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionId" text NOT NULL,
	"groupId" text NOT NULL,
	"scimUserId" text NOT NULL,
	"membershipKey" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	CONSTRAINT "scimGroupMember_membershipKey_uidx" UNIQUE("membershipKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimIdentityTombstone" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionId" text NOT NULL,
	"provisioningDomainId" text NOT NULL,
	"externalId" text NOT NULL,
	"externalIdKey" text NOT NULL,
	"userId" text NOT NULL,
	"profile" text NOT NULL,
	"deletedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "scimIdentityTombstone_externalIdKey_uidx" UNIQUE("externalIdKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimManagedConnection" (
	"id" text PRIMARY KEY NOT NULL,
	"creationRequestId" text NOT NULL,
	"connectionId" text NOT NULL,
	"provisioningDomainId" text NOT NULL,
	"status" text NOT NULL,
	"revision" integer NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"createdBy" text NOT NULL,
	"decommissionStartedAt" timestamp with time zone,
	"decommissionStartedBy" text,
	"decommissionedAt" timestamp with time zone,
	"decommissionedBy" text,
	CONSTRAINT "scimManagedConnection_creationRequestId_uidx" UNIQUE("creationRequestId"),
	CONSTRAINT "scimManagedConnection_connectionId_uidx" UNIQUE("connectionId")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimManagedConnectionEvent" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionRecordId" text NOT NULL,
	"eventKey" text NOT NULL,
	"sequence" integer NOT NULL,
	"type" text NOT NULL,
	"actorId" text NOT NULL,
	"credentialId" text,
	"createdAt" timestamp with time zone NOT NULL,
	CONSTRAINT "scimManagedConnectionEvent_eventKey_uidx" UNIQUE("eventKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimManagedCredential" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionRecordId" text NOT NULL,
	"credentialId" text NOT NULL,
	"tokenDigest" text NOT NULL,
	"hashVersion" text NOT NULL,
	"activeSlotKey" text NOT NULL,
	"status" text NOT NULL,
	"serializedScopes" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"createdBy" text NOT NULL,
	"lastUsedAt" timestamp with time zone,
	"revokedAt" timestamp with time zone,
	"revokedBy" text,
	"decommissionedAt" timestamp with time zone,
	CONSTRAINT "scimManagedCredential_credentialId_uidx" UNIQUE("credentialId"),
	CONSTRAINT "scimManagedCredential_activeSlotKey_uidx" UNIQUE("activeSlotKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimProjectionGrant" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionId" text NOT NULL,
	"provisioningDomainId" text NOT NULL,
	"scimUserId" text NOT NULL,
	"userId" text NOT NULL,
	"sourceKind" text NOT NULL,
	"sourceId" text NOT NULL,
	"sourceValue" text,
	"role" text NOT NULL,
	"grantKey" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "scimProjectionGrant_grantKey_uidx" UNIQUE("grantKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimSubject" (
	"id" text PRIMARY KEY NOT NULL,
	"userId" text NOT NULL,
	"profileSourceId" text,
	"revision" integer NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "scimSubject_userId_uidx" UNIQUE("userId")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."scimUser" (
	"id" text PRIMARY KEY NOT NULL,
	"connectionId" text NOT NULL,
	"provisioningDomainId" text NOT NULL,
	"userId" text NOT NULL,
	"connectionUserKey" text NOT NULL,
	"userName" text NOT NULL,
	"userNameKey" text NOT NULL,
	"primaryEmail" text NOT NULL,
	"workEmailValueIndex" text NOT NULL,
	"emailValueIndex" text NOT NULL,
	"displayName" text NOT NULL,
	"formattedName" text NOT NULL,
	"givenName" text,
	"familyName" text,
	"serializedEmails" text NOT NULL,
	"serializedAttributes" text,
	"externalId" text,
	"externalIdKey" text,
	"active" boolean NOT NULL,
	"orderKey" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "scimUser_connectionUserKey_uidx" UNIQUE("connectionUserKey"),
	CONSTRAINT "scimUser_userNameKey_uidx" UNIQUE("userNameKey"),
	CONSTRAINT "scimUser_externalIdKey_uidx" UNIQUE("externalIdKey"),
	CONSTRAINT "scimUser_orderKey_uidx" UNIQUE("orderKey")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."session" (
	"id" text PRIMARY KEY NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	"ipAddress" text,
	"userAgent" text,
	"userId" text NOT NULL,
	"activeOrganizationId" text,
	"ssoConnection" text,
	"signInMethod" text,
	"signInProviderId" text,
	"signInAccountId" text,
	"reauthenticatedAt" timestamp with time zone,
	CONSTRAINT "session_token_uidx" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."session_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"organization" text NOT NULL,
	"lifetimeSeconds" integer NOT NULL,
	"idleTimeoutSeconds" integer NOT NULL,
	CONSTRAINT "session_policy_organization_uidx" UNIQUE("organization")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."sign_in_counter" (
	"id" text PRIMARY KEY NOT NULL,
	"value" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."ssoProvider" (
	"id" text PRIMARY KEY NOT NULL,
	"issuer" text NOT NULL,
	"oidcConfig" text,
	"samlConfig" text,
	"userId" text NOT NULL,
	"providerId" text NOT NULL,
	"organizationId" text,
	"domain" text NOT NULL,
	"domainVerified" boolean,
	"externalIdClaim" text,
	"scimConnection" text,
	CONSTRAINT "ssoProvider_providerId_uidx" UNIQUE("providerId")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"emailVerified" boolean DEFAULT false NOT NULL,
	"image" text,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	"signInsEnded" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "user_email_uidx" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "puni_auth"."verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "puni_auth"."account" ADD CONSTRAINT "account_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."invitation" ADD CONSTRAINT "invitation_organizationId_organization_id_fk" FOREIGN KEY ("organizationId") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."invitation" ADD CONSTRAINT "invitation_inviterId_user_id_fk" FOREIGN KEY ("inviterId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."join_policy" ADD CONSTRAINT "join_policy_organization_organization_id_fk" FOREIGN KEY ("organization") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."join_request" ADD CONSTRAINT "join_request_organization_organization_id_fk" FOREIGN KEY ("organization") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."link_prompt" ADD CONSTRAINT "link_prompt_organization_organization_id_fk" FOREIGN KEY ("organization") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."member" ADD CONSTRAINT "member_organizationId_organization_id_fk" FOREIGN KEY ("organizationId") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."member" ADD CONSTRAINT "member_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_clientId_oauthClient_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "puni_auth"."oauthClient"("clientId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_sessionId_session_id_fk" FOREIGN KEY ("sessionId") REFERENCES "puni_auth"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_refreshId_oauthRefreshToken_id_fk" FOREIGN KEY ("refreshId") REFERENCES "puni_auth"."oauthRefreshToken"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthClient" ADD CONSTRAINT "oauthClient_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthClientResource" ADD CONSTRAINT "oauthClientResource_clientId_oauthClient_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "puni_auth"."oauthClient"("clientId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthClientResource" ADD CONSTRAINT "oauthClientResource_resourceId_oauthResource_identifier_fk" FOREIGN KEY ("resourceId") REFERENCES "puni_auth"."oauthResource"("identifier") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthConsent" ADD CONSTRAINT "oauthConsent_clientId_oauthClient_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "puni_auth"."oauthClient"("clientId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthConsent" ADD CONSTRAINT "oauthConsent_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_clientId_oauthClient_clientId_fk" FOREIGN KEY ("clientId") REFERENCES "puni_auth"."oauthClient"("clientId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_sessionId_session_id_fk" FOREIGN KEY ("sessionId") REFERENCES "puni_auth"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."organization_domain" ADD CONSTRAINT "organization_domain_organization_organization_id_fk" FOREIGN KEY ("organization") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."passkey" ADD CONSTRAINT "passkey_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."recovery" ADD CONSTRAINT "recovery_organization_organization_id_fk" FOREIGN KEY ("organization") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."rollout" ADD CONSTRAINT "rollout_organization_organization_id_fk" FOREIGN KEY ("organization") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimGroupMember" ADD CONSTRAINT "scimGroupMember_groupId_scimGroup_id_fk" FOREIGN KEY ("groupId") REFERENCES "puni_auth"."scimGroup"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimGroupMember" ADD CONSTRAINT "scimGroupMember_scimUserId_scimUser_id_fk" FOREIGN KEY ("scimUserId") REFERENCES "puni_auth"."scimUser"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimIdentityTombstone" ADD CONSTRAINT "scimIdentityTombstone_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimManagedConnectionEvent" ADD CONSTRAINT "scimManagedConnectionEvent_connectionRecordId_scimManagedConnection_id_fk" FOREIGN KEY ("connectionRecordId") REFERENCES "puni_auth"."scimManagedConnection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimManagedCredential" ADD CONSTRAINT "scimManagedCredential_connectionRecordId_scimManagedConnection_id_fk" FOREIGN KEY ("connectionRecordId") REFERENCES "puni_auth"."scimManagedConnection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimProjectionGrant" ADD CONSTRAINT "scimProjectionGrant_scimUserId_scimUser_id_fk" FOREIGN KEY ("scimUserId") REFERENCES "puni_auth"."scimUser"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimProjectionGrant" ADD CONSTRAINT "scimProjectionGrant_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimSubject" ADD CONSTRAINT "scimSubject_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."scimUser" ADD CONSTRAINT "scimUser_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."session" ADD CONSTRAINT "session_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."session_policy" ADD CONSTRAINT "session_policy_organization_organization_id_fk" FOREIGN KEY ("organization") REFERENCES "puni_auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puni_auth"."ssoProvider" ADD CONSTRAINT "ssoProvider_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "puni_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "puni_auth"."account" USING btree ("userId");--> statement-breakpoint
CREATE UNIQUE INDEX "account_providerId_accountId_uidx" ON "puni_auth"."account" USING btree ("providerId","accountId");--> statement-breakpoint
CREATE INDEX "activity_log_organization_at_idx" ON "puni_auth"."activity_log" USING btree ("organization","at");--> statement-breakpoint
CREATE INDEX "agent_owner_idx" ON "puni_auth"."agent" USING btree ("owner");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_implicit_uidx" ON "puni_auth"."agent" USING btree ("implicitPerson","implicitClient","organization");--> statement-breakpoint
CREATE INDEX "consent_choice_session_idx" ON "puni_auth"."consent_choice" USING btree ("session");--> statement-breakpoint
CREATE INDEX "consent_choice_requestDigest_idx" ON "puni_auth"."consent_choice" USING btree ("requestDigest");--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_deviceCode_uidx" ON "puni_auth"."deviceCode" USING btree ("deviceCode");--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_userCode_uidx" ON "puni_auth"."deviceCode" USING btree ("userCode");--> statement-breakpoint
CREATE INDEX "dpop_proof_expiresAt_idx" ON "puni_auth"."dpop_proof" USING btree ("expiresAt");--> statement-breakpoint
CREATE UNIQUE INDEX "dpop_proof_keyThumbprint_proofId_uidx" ON "puni_auth"."dpop_proof" USING btree ("keyThumbprint","proofId");--> statement-breakpoint
CREATE INDEX "event_at_idx" ON "puni_auth"."event" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "event_topic_sequence_uidx" ON "puni_auth"."event" USING btree ("topic","sequence");--> statement-breakpoint
CREATE INDEX "grant_organization_idx" ON "puni_auth"."grant" USING btree ("organization");--> statement-breakpoint
CREATE INDEX "grant_person_idx" ON "puni_auth"."grant" USING btree ("person");--> statement-breakpoint
CREATE INDEX "grant_session_idx" ON "puni_auth"."grant" USING btree ("session");--> statement-breakpoint
CREATE INDEX "grant_agent_idx" ON "puni_auth"."grant" USING btree ("agent");--> statement-breakpoint
CREATE INDEX "grant_parent_idx" ON "puni_auth"."grant" USING btree ("parent");--> statement-breakpoint
CREATE UNIQUE INDEX "grant_active_self_uidx" ON "puni_auth"."grant" USING btree ("session","organization") WHERE "puni_auth"."grant"."kind" = 'self' and "puni_auth"."grant"."state" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "idp_certificate_connection_fingerprint_uidx" ON "puni_auth"."idp_certificate" USING btree ("connection","fingerprint");--> statement-breakpoint
CREATE INDEX "invitation_organizationId_idx" ON "puni_auth"."invitation" USING btree ("organizationId");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "puni_auth"."invitation" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "join_policy_organization_domain_uidx" ON "puni_auth"."join_policy" USING btree ("organization","domain");--> statement-breakpoint
CREATE INDEX "join_request_organization_idx" ON "puni_auth"."join_request" USING btree ("organization");--> statement-breakpoint
CREATE UNIQUE INDEX "join_request_open_uidx" ON "puni_auth"."join_request" USING btree ("organization","person") WHERE "puni_auth"."join_request"."state" = 'open';--> statement-breakpoint
CREATE INDEX "link_intent_person_idx" ON "puni_auth"."link_intent" USING btree ("person");--> statement-breakpoint
CREATE INDEX "link_intent_oauthState_idx" ON "puni_auth"."link_intent" USING btree ("oauthState");--> statement-breakpoint
CREATE INDEX "link_intent_authnRequestId_idx" ON "puni_auth"."link_intent" USING btree ("authnRequestId");--> statement-breakpoint
CREATE UNIQUE INDEX "link_prompt_organization_person_uidx" ON "puni_auth"."link_prompt" USING btree ("organization","person");--> statement-breakpoint
CREATE INDEX "member_organizationId_idx" ON "puni_auth"."member" USING btree ("organizationId");--> statement-breakpoint
CREATE INDEX "member_userId_idx" ON "puni_auth"."member" USING btree ("userId");--> statement-breakpoint
CREATE UNIQUE INDEX "member_organizationId_userId_uidx" ON "puni_auth"."member" USING btree ("organizationId","userId");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_clientId_idx" ON "puni_auth"."oauthAccessToken" USING btree ("clientId");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_sessionId_idx" ON "puni_auth"."oauthAccessToken" USING btree ("sessionId");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_userId_idx" ON "puni_auth"."oauthAccessToken" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" ON "puni_auth"."oauthAccessToken" USING btree ("authorizationCodeId");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_refreshId_idx" ON "puni_auth"."oauthAccessToken" USING btree ("refreshId");--> statement-breakpoint
CREATE INDEX "oauthClient_userId_idx" ON "puni_auth"."oauthClient" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "oauthClientResource_clientId_idx" ON "puni_auth"."oauthClientResource" USING btree ("clientId");--> statement-breakpoint
CREATE INDEX "oauthClientResource_resourceId_idx" ON "puni_auth"."oauthClientResource" USING btree ("resourceId");--> statement-breakpoint
CREATE UNIQUE INDEX "oauthClientResource_clientId_resourceId_uidx" ON "puni_auth"."oauthClientResource" USING btree ("clientId","resourceId");--> statement-breakpoint
CREATE INDEX "oauthConsent_clientId_idx" ON "puni_auth"."oauthConsent" USING btree ("clientId");--> statement-breakpoint
CREATE INDEX "oauthConsent_userId_idx" ON "puni_auth"."oauthConsent" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_clientId_idx" ON "puni_auth"."oauthRefreshToken" USING btree ("clientId");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_sessionId_idx" ON "puni_auth"."oauthRefreshToken" USING btree ("sessionId");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_userId_idx" ON "puni_auth"."oauthRefreshToken" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" ON "puni_auth"."oauthRefreshToken" USING btree ("authorizationCodeId");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_domain_organization_domain_uidx" ON "puni_auth"."organization_domain" USING btree ("organization","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_domain_verified_uidx" ON "puni_auth"."organization_domain" USING btree ("domain") WHERE "puni_auth"."organization_domain"."state" = 'verified';--> statement-breakpoint
CREATE INDEX "passkey_userId_idx" ON "puni_auth"."passkey" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "passkey_credentialID_idx" ON "puni_auth"."passkey" USING btree ("credentialID");--> statement-breakpoint
CREATE UNIQUE INDEX "rate_counter_keyHash_windowStart_uidx" ON "puni_auth"."rate_counter" USING btree ("keyHash","windowStart");--> statement-breakpoint
CREATE INDEX "recovery_organization_idx" ON "puni_auth"."recovery" USING btree ("organization");--> statement-breakpoint
CREATE INDEX "refresh_family_grant_idx" ON "puni_auth"."refresh_family" USING btree ("grant");--> statement-breakpoint
CREATE INDEX "refresh_family_codeHash_idx" ON "puni_auth"."refresh_family" USING btree ("codeHash");--> statement-breakpoint
CREATE INDEX "refresh_token_family_idx" ON "puni_auth"."refresh_token" USING btree ("family");--> statement-breakpoint
CREATE INDEX "scimConnectionBinding_connectionId_idx" ON "puni_auth"."scimConnectionBinding" USING btree ("connectionId");--> statement-breakpoint
CREATE INDEX "scimGroup_connectionId_idx" ON "puni_auth"."scimGroup" USING btree ("connectionId");--> statement-breakpoint
CREATE INDEX "scimGroup_provisioningDomainId_idx" ON "puni_auth"."scimGroup" USING btree ("provisioningDomainId");--> statement-breakpoint
CREATE INDEX "scimGroupMember_connectionId_idx" ON "puni_auth"."scimGroupMember" USING btree ("connectionId");--> statement-breakpoint
CREATE INDEX "scimGroupMember_groupId_idx" ON "puni_auth"."scimGroupMember" USING btree ("groupId");--> statement-breakpoint
CREATE INDEX "scimGroupMember_scimUserId_idx" ON "puni_auth"."scimGroupMember" USING btree ("scimUserId");--> statement-breakpoint
CREATE INDEX "scimIdentityTombstone_connectionId_idx" ON "puni_auth"."scimIdentityTombstone" USING btree ("connectionId");--> statement-breakpoint
CREATE INDEX "scimIdentityTombstone_provisioningDomainId_idx" ON "puni_auth"."scimIdentityTombstone" USING btree ("provisioningDomainId");--> statement-breakpoint
CREATE INDEX "scimIdentityTombstone_userId_idx" ON "puni_auth"."scimIdentityTombstone" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "scimManagedConnection_provisioningDomainId_idx" ON "puni_auth"."scimManagedConnection" USING btree ("provisioningDomainId");--> statement-breakpoint
CREATE INDEX "scimManagedConnectionEvent_connectionRecordId_idx" ON "puni_auth"."scimManagedConnectionEvent" USING btree ("connectionRecordId");--> statement-breakpoint
CREATE INDEX "scimManagedCredential_connectionRecordId_idx" ON "puni_auth"."scimManagedCredential" USING btree ("connectionRecordId");--> statement-breakpoint
CREATE INDEX "scimProjectionGrant_connectionId_idx" ON "puni_auth"."scimProjectionGrant" USING btree ("connectionId");--> statement-breakpoint
CREATE INDEX "scimProjectionGrant_provisioningDomainId_idx" ON "puni_auth"."scimProjectionGrant" USING btree ("provisioningDomainId");--> statement-breakpoint
CREATE INDEX "scimProjectionGrant_scimUserId_idx" ON "puni_auth"."scimProjectionGrant" USING btree ("scimUserId");--> statement-breakpoint
CREATE INDEX "scimProjectionGrant_userId_idx" ON "puni_auth"."scimProjectionGrant" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "scimSubject_profileSourceId_idx" ON "puni_auth"."scimSubject" USING btree ("profileSourceId");--> statement-breakpoint
CREATE INDEX "scimUser_connectionId_idx" ON "puni_auth"."scimUser" USING btree ("connectionId");--> statement-breakpoint
CREATE INDEX "scimUser_provisioningDomainId_idx" ON "puni_auth"."scimUser" USING btree ("provisioningDomainId");--> statement-breakpoint
CREATE INDEX "scimUser_userId_idx" ON "puni_auth"."scimUser" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "puni_auth"."session" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "puni_auth"."verification" USING btree ("identifier");
export type { PuniAgent } from './agent';
export {
  accessCatalogue,
  permissionsOfRole,
  permissionsOfScopes,
  type PuniOrganizationRole,
  type PuniPermission,
} from './catalogue';
export { decide, type PuniDecision } from './decide';
export {
  effectiveGrantOf,
  type PuniAccessContext,
  type PuniEffectiveGrant,
} from './effective-grant';
export {
  grantKindOf,
  grantKinds,
  type PuniGrant,
  type PuniGrantId,
  type PuniGrantKind,
} from './grant';
export {
  principalKindOf,
  type PuniPrincipalKind,
  type PuniSubProfile,
  subProfileOf,
} from './principal';
export { isWithinConfinement, type PuniSsoConfinement } from './sso-confinement';
export {
  decideSsoLink,
  decideSsoSignIn,
  emailDomainOf,
  endedIntent,
  isEmailDeniedBy,
  isIntentOfReturn,
  mayManageSso,
  type PuniIntentFacts,
  type PuniReturnFacts,
  type PuniSsoFacts,
  type PuniSsoResolution,
} from './sso-sign-in';
export {
  commonTargets,
  isTargetOfOrganization,
  isTargetWithin,
  type PuniTarget,
  targetOf,
} from './targets';

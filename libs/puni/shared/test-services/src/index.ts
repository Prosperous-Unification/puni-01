/**
 * The services the tests share, PostgreSQL and Keycloak: the variables that name them, the images
 * CI pins for them in its integration job, and the owner label that tells when a container's
 * process is gone; the targets they run on (this machine or a Docker host over SSH), each
 * target's owner-only state with its generated credentials, and the lock that serialises the
 * commands that change a target. Each function reads only through the ports it is given.
 */
export {
  generateCredentials,
  maskedCredentials,
  sharedServerSettings,
  type PuniServiceCredentials,
} from './credentials';
export {
  PuniPinnedServiceRefused,
  PuniServiceLockNotHeld,
  PuniServiceStateUnreadable,
  PuniServiceTargetNameRefused,
  PuniServiceTargetsRefused,
  PuniServiceTargetUnknown,
} from './failures';
export {
  releaseLock,
  removeLeftoverGuards,
  replaceGuardPathOf,
  tryTakeLock,
  type PuniLockAttempt,
} from './lock';
export { isProcessOwnerFromEarlierBoot, isProcessOwnerGone, readProcessOwner } from './owner';
export { readPinnedService } from './pins';
export {
  ownerLabel,
  serviceVariables,
  servicesNamespaceIn,
  type PuniServicesNamespace,
  type PuniTestService,
} from './services';
export {
  lockPathOf,
  makeStateDirectory,
  readTargetState,
  statePathOf,
  writeTargetState,
  type PuniTargetState,
} from './state';
export {
  localTarget,
  readServiceTargets,
  requireTargetName,
  serviceTargetOf,
  targetNamePattern,
  type PuniServiceTarget,
  type PuniServiceTargets,
} from './target';
export type { PuniFileSystem, PuniHostConfiguration, PuniIds } from './contract';

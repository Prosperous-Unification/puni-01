/**
 * The services the tests share, PostgreSQL and Keycloak: the variables that name them, the images
 * CI pins for them in its integration job, and the owner label that tells when a container's
 * process is gone; the targets they run on (this machine or a Docker host over SSH), each
 * target's owner-only state with its generated credentials, the lock that serialises the
 * commands that change a target, the one docker runner, how a service's container is run,
 * labelled and read back, and the Postgres leases (a database per consumer, recorded in the
 * server) with the lock session that holds lease takes off while Postgres is removed; the
 * port and directory of the bun shim that gives each direct `bun test` under the marker a nested
 * lease of its own; and what an Nx test target and the marked gate run, under services run when
 * PUNI_TEST_SERVICES_TARGET is set, with the fingerprint of the service set a cache entry is
 * keyed on. Each function reads only through the ports it is given.
 */
export { bunShimDirectoryIn, type PuniBunShimSource, type PuniBunShims } from './bun-shim';
export {
  generateCredentials,
  maskedCredentials,
  sharedServerSettings,
  type PuniServiceCredentials,
} from './credentials';
export {
  credentialOf,
  publishedPortOf,
  serviceContainersOf,
  serviceLabelsOf,
  serviceListArgs,
  serviceRunArgs,
  type PuniPinnedService,
  type PuniServiceContainer,
} from './containers';
export {
  dockerArgvOf,
  dockerEnvironmentOf,
  runDocker,
  type PuniDockerAnswer,
  type PuniDockerRunner,
} from './docker';
export {
  PuniBunShimRefused,
  PuniDockerUnstarted,
  PuniLeaseCommandFailed,
  PuniLeaseCommentUnreadable,
  PuniLeaseNameRefused,
  PuniLeaseServerDown,
  PuniPinnedServiceRefused,
  PuniServiceContainerUnreadable,
  PuniServiceLockNotHeld,
  PuniServiceStateUnreadable,
  PuniServiceTargetNameRefused,
  PuniServiceTargetsRefused,
  PuniServiceTargetUnknown,
  PuniTestTargetCommandMissing,
  PuniTestServicesFingerprintMissing,
} from './failures';
export {
  releaseLock,
  removeLeftoverGuards,
  replaceGuardPathOf,
  tryTakeLock,
  type PuniLockAttempt,
} from './lock';
export {
  dropLease,
  endGoneLeaseLockHolds,
  endLeaseLockHold,
  endLeaseLockHoldWithThisProcess,
  holdLeaseLock,
  isLeaseLockHeldBy,
  leaseDatabasePattern,
  leaseHoldingOf,
  leaseLockKey,
  leaseServerOf,
  leaseTiming,
  leaseVerdictOf,
  listLeases,
  listLeasesWhileLockHeld,
  newLeaseLockHolder,
  releaseLease,
  releaseLeaseWithThisProcess,
  renewLease,
  requireLeaseDatabase,
  takeLease,
  type PuniLeaseHolding,
  type PuniLeaseServer,
  type PuniLeaseVerdict,
  type PuniListedLease,
  type PuniServiceLease,
} from './leases';
export { isProcessOwnerFromEarlierBoot, isProcessOwnerGone, readProcessOwner } from './owner';
export { readPinnedService } from './pins';
export {
  ownerLabel,
  serviceContainerOf,
  serviceLabels,
  serviceUrlOf,
  serviceVariables,
  servicesNamespaceIn,
  servicesRunVariables,
  servicesNamespaceOfHost,
  testServices,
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
export {
  gateRunOf,
  serviceSetFingerprint,
  testTargetRunOf,
  type PuniTestTargetRun,
} from './test-target';
export type {
  PuniClock,
  PuniFileSystem,
  PuniHostConfiguration,
  PuniIds,
  PuniProcessRunner,
  PuniServiceAnswer,
  PuniTestServiceHost,
} from './contract';

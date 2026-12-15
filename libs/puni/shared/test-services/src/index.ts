/**
 * The services the tests share, PostgreSQL and Keycloak: the variables that name them, the images
 * CI pins for them in its integration job, and the owner label that tells when a container's
 * process is gone. Each function reads only through the ports it is given.
 */
export { PuniPinnedServiceRefused } from './failures';
export { isProcessOwnerGone, readProcessOwner } from './owner';
export { readPinnedService } from './pins';
export { ownerLabel, serviceVariables, type PuniTestService } from './services';

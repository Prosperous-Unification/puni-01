import { defineException } from 'application-exception';

export const PuniPinnedServiceRefused = defineException({
  tag: 'puni/shared-test-services/PinnedServiceRefused',
  message: ({ path, problems }: { path: string; problems: readonly string[] }) =>
    `${path} does not say how to start the services of the integration tests: ${problems.join('; ')}`,
});

export const PuniServiceTargetsRefused = defineException({
  tag: 'puni/shared-test-services/ServiceTargetsRefused',
  message: ({ path, problems }: { path: string; problems: readonly string[] }) =>
    `${path} does not say where the shared test services run: ${problems.join('; ')}`,
});

export const PuniServiceTargetNameRefused = defineException({
  tag: 'puni/shared-test-services/ServiceTargetNameRefused',
  message: ({ name, pattern }: { name: string; pattern: string }) =>
    `the service target ${JSON.stringify(name)} is not a name matching ${pattern}`,
});

export const PuniServiceTargetUnknown = defineException({
  tag: 'puni/shared-test-services/ServiceTargetUnknown',
  message: ({ path, target }: { path: string; target: string }) =>
    `${path} names no service target ${JSON.stringify(target)}`,
});

export const PuniServiceStateUnreadable = defineException({
  tag: 'puni/shared-test-services/ServiceStateUnreadable',
  message: ({ path, problems }: { path: string; problems: readonly string[] }) =>
    `${path} is not the state of a service target: ${problems.join('; ')}`,
});

export const PuniServiceLockNotHeld = defineException({
  tag: 'puni/shared-test-services/ServiceLockNotHeld',
  message: ({ path, owner, found }: { path: string; owner: string; found: string }) =>
    `${path} is not held by the live process ${owner}: it names ${found}`,
});

/** The shim's first line runs `path` and its code names it, so each path it fixes is checked first. */
export const PuniBunShimRefused = defineException({
  tag: 'puni/shared-test-services/BunShimRefused',
  message: ({ path, problem }: { path: string; problem: string }) =>
    `the bun shim cannot be written with ${JSON.stringify(path)}: ${problem}`,
});

export const PuniDockerUnstarted = defineException({
  tag: 'puni/shared-test-services/DockerUnstarted',
  message: ({ reason }: { reason: string }) => `docker could not be started: ${reason}`,
});

export const PuniLeaseNameRefused = defineException({
  tag: 'puni/shared-test-services/LeaseNameRefused',
  message: ({ name, pattern }: { name: string; pattern: string }) =>
    `${JSON.stringify(name)} is not a lease database name matching ${pattern}`,
});

export const PuniLeaseCommandFailed = defineException({
  tag: 'puni/shared-test-services/LeaseCommandFailed',
  message: ({ step, container, reason }: { step: string; container: string; reason: string }) =>
    `psql in ${container} could not ${step}: ${reason}`,
});

export const PuniLeaseCommentUnreadable = defineException({
  tag: 'puni/shared-test-services/LeaseCommentUnreadable',
  message: ({ database, problems }: { database: string; problems: readonly string[] }) =>
    `the comment on the lease database ${database} does not name its holder and expiry: ${problems.join('; ')}`,
});

export const PuniServiceContainerUnreadable = defineException({
  tag: 'puni/shared-test-services/ServiceContainerUnreadable',
  message: ({ problems }: { problems: readonly string[] }) =>
    `docker does not describe the shared services' containers as they are started: ${problems.join('; ')}`,
});

export const PuniLeaseServerDown = defineException({
  tag: 'puni/shared-test-services/LeaseServerDown',
  message: ({ target, container, step }: { target: string; container: string; step: string }) =>
    `Postgres of the service target ${target} is down: its container ${container} is not running, so psql could not ${step}; start it with puni dash ops services up postgres --target ${target}`,
});

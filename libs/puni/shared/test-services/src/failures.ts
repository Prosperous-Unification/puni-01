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

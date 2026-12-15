import { defineException } from 'application-exception';

export const PuniPinnedServiceRefused = defineException({
  tag: 'puni/shared-test-services/PinnedServiceRefused',
  message: ({ path, problems }: { path: string; problems: readonly string[] }) =>
    `${path} does not say how to start the services of the integration tests: ${problems.join('; ')}`,
});

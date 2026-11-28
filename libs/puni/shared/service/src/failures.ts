import { defineException } from 'application-exception';

/**
 * The env was asked for outside a call. The env exists only in the child container a call opens,
 * so whatever asked was resolved from the host's own container.
 */
export const EnvOutsideCall = defineException({
  tag: 'puni/shared-service/EnvOutsideCall',
  message: () =>
    'the env exists only inside a service call; resolve the service from the call container callService opens',
});

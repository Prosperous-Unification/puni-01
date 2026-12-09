import { defineException } from 'application-exception';

export const PuniEnvOutsideCall = defineException({
  tag: 'puni/shared-service/EnvOutsideCall',
  message: () =>
    'the env exists only inside a service call; resolve the service from the call container callService opens',
});

export const PuniSecretNotDeclared = defineException({
  tag: 'puni/shared-service/SecretNotDeclared',
  message: ({ name }: { name: string }) =>
    `the call asked for the secret ${name}, which its env does not declare; add ${name} to env.secrets`,
});

export const PuniSecretProviderUnknown = defineException({
  tag: 'puni/shared-service/SecretProviderUnknown',
  message: ({ name, provider, installed }: { name: string; provider: string; installed: string }) =>
    `the secret ${name} names the provider ${provider}, which this host does not install; installed: ${installed}`,
});

export const PuniServiceCallRefused = defineException({
  tag: 'puni/shared-service/CallRefused',
  message: ({
    reason,
  }: {
    readonly reason: string;
    readonly repair?: 'record-values' | undefined;
  }) => reason,
});

export const PuniServiceCallDefective = defineException({
  tag: 'puni/shared-service/CallDefective',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export function refuseCall(reason: string, cause?: unknown, repair?: 'record-values'): never {
  throw new PuniServiceCallRefused({ details: { reason, repair }, cause });
}

export function defectCall(reason: string, cause?: unknown): never {
  throw new PuniServiceCallDefective({ details: { reason }, cause });
}

/** A tool a call runs (ssh, a command in a worktree) that could not start, as its call's defect. */
export const PuniToolUnstarted = defineException({
  tag: 'puni/shared-service/ToolUnstarted',
  message: ({ tool, reason }: { readonly tool: string; readonly reason: string }) =>
    `${tool} could not start: ${reason}`,
});

/** Ends the call as a defect whose cause is {@link PuniToolUnstarted}. */
export function defectToolUnstarted(tool: string, reason: string): never {
  const unstarted = new PuniToolUnstarted({ details: { tool, reason } });
  return defectCall(unstarted.message, unstarted);
}

export const PuniCallCloseFailed = defineException({
  tag: 'puni/shared-service/CallCloseFailed',
  message: 'a service failed, then its call did not close',
});

export const PuniSecretLeasesUnreleased = defineException({
  tag: 'puni/shared-service/SecretLeasesUnreleased',
  message: ({ unreleased, held }: { unreleased: number; held: number }) =>
    `${String(unreleased)} of ${String(held)} secret leases were not released; they are kept for the next release`,
});

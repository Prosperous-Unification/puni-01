import { defineException } from 'application-exception';

export const PuniSignalUnknown = defineException({
  tag: 'puni/shared-adapters/SignalUnknown',
  message: ({ signalCode }: { signalCode: string }) =>
    `a child was ended by the signal ${signalCode}, which has no number here`,
});

/** It would resolve against the working directory, which may be a source tree. */
export const PuniPathNotAbsolute = defineException({
  tag: 'puni/shared-adapters/PathNotAbsolute',
  message: ({ path }: { path: string }) =>
    `${path} is not an absolute path; the file system changes only absolute paths`,
});

export const PuniEnvSecretMissing = defineException({
  tag: 'puni/shared-adapters/EnvSecretMissing',
  message: ({ variable }: { variable: string }) =>
    `the secret ${variable} is not set in this environment; set ${variable}, or name another provider`,
});

export const PuniEnvSecretRefRefused = defineException({
  tag: 'puni/shared-adapters/EnvSecretRefRefused',
  message: ({ variable }: { variable: string }) =>
    `the secret ${variable} names a field or a version, which an environment variable does not have`,
});

export const PuniWbsRequestFailed = defineException({
  tag: 'puni/shared-adapters/WbsRequestFailed',
  message: ({ request, reason }: { request: string; reason: string }) =>
    `the WBS refused or failed ${request}: ${reason}`,
});

export const PuniRunStoreUnopened = defineException({
  tag: 'puni/shared-adapters/RunStoreUnopened',
  message: ({ store, reason }: { store: string; reason: string }) =>
    `cannot open the run store ${store}: ${reason}`,
});

export const PuniTraceUnsent = defineException({
  tag: 'puni/shared-adapters/TraceUnsent',
  message: ({ address, reason }: { address: string; reason: string }) =>
    `the collector at ${address} did not take the spans: ${reason}`,
});

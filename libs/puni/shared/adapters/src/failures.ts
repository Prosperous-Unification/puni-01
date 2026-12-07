import { defineException } from 'application-exception';

/** A child ended by a signal the runtime names but this platform gives no number. */
export const PuniSignalUnknown = defineException({
  tag: 'puni/shared-adapters/SignalUnknown',
  message: ({ signalCode }: { signalCode: string }) =>
    `a child was ended by the signal ${signalCode}, which has no number here`,
});

/**
 * A relative path given to a file system method that changes the file system: it would resolve
 * against the process's working directory, which may be a source tree.
 */
export const PuniPathNotAbsolute = defineException({
  tag: 'puni/shared-adapters/PathNotAbsolute',
  message: ({ path }: { path: string }) =>
    `${path} is not an absolute path; the file system changes only absolute paths`,
});

/** An environment variable a secret reference names that this process's environment does not set. */
export const PuniEnvSecretMissing = defineException({
  tag: 'puni/shared-adapters/EnvSecretMissing',
  message: ({ variable }: { variable: string }) =>
    `the secret ${variable} is not set in this environment; set ${variable}, or name another provider`,
});

/** A reference to an environment variable that asks for a field or a version, which variables lack. */
export const PuniEnvSecretRefRefused = defineException({
  tag: 'puni/shared-adapters/EnvSecretRefRefused',
  message: ({ variable }: { variable: string }) =>
    `the secret ${variable} names a field or a version, which an environment variable does not have`,
});

/** A WBS server that refused a request or could not be reached, naming the request and why. */
export const PuniWbsRequestFailed = defineException({
  tag: 'puni/shared-adapters/WbsRequestFailed',
  message: ({ request, reason }: { request: string; reason: string }) =>
    `the WBS refused or failed ${request}: ${reason}`,
});

/** A run store that cannot be opened, named without the password a PostgreSQL URL carries. */
export const PuniRunStoreUnopened = defineException({
  tag: 'puni/shared-adapters/RunStoreUnopened',
  message: ({ store, reason }: { store: string; reason: string }) =>
    `cannot open the run store ${store}: ${reason}`,
});

/** Spans the collector at `address` did not take, and why. */
export const PuniTraceUnsent = defineException({
  tag: 'puni/shared-adapters/TraceUnsent',
  message: ({ address, reason }: { address: string; reason: string }) =>
    `the collector at ${address} did not take the spans: ${reason}`,
});

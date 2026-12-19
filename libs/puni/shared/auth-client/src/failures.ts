import { defineException } from 'application-exception';

export const PuniKeyFileUnreadable = defineException({
  tag: 'puni/shared-auth-client/KeyFileUnreadable',
  message: ({ path, problem }: { readonly path: string; readonly problem: string }) =>
    `the key file ${path} holds no private P-256 JWK: ${problem}; move it away and sign in again for a new key`,
});

export const PuniKeyFileMissing = defineException({
  tag: 'puni/shared-auth-client/KeyFileMissing',
  message: ({ path }: { readonly path: string }) => `there is no key file at ${path}`,
});

export const PuniKeyFileExposed = defineException({
  tag: 'puni/shared-auth-client/KeyFileExposed',
  message: ({ path, mode }: { readonly path: string; readonly mode: string }) =>
    `the key file ${path} has mode ${mode}, which lets others read it; run chmod 600 on it`,
});

export const PuniCredentialFileUnreadable = defineException({
  tag: 'puni/shared-auth-client/CredentialFileUnreadable',
  message: ({ path, problem }: { readonly path: string; readonly problem: string }) =>
    `the credential file ${path} is not one puni wrote: ${problem}; sign in again to replace it`,
});

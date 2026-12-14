import { defineException } from 'application-exception';

export const PuniSecretPathRefused = defineException({
  tag: 'puni/user-platform-secrets/SecretPathRefused',
  message: ({ path }: { path: string }) =>
    `the secret path ${path} is refused: write it in lower-case words and digits, joined by - and /`,
});

export const PuniSecretMissing = defineException({
  tag: 'puni/user-platform-secrets/SecretMissing',
  message: ({ path, variable }: { path: string; variable: string }) =>
    `there is no secret at ${path}: the environment variable ${variable} is not set`,
});

export const PuniSecretNotWritable = defineException({
  tag: 'puni/user-platform-secrets/SecretNotWritable',
  message: ({ path, variable }: { path: string; variable: string }) =>
    `the secret ${path} cannot be written, since this SecretStore only reads its environment: set ${variable} there and start the service again`,
});

export const PuniSecretLeaseRefused = defineException({
  tag: 'puni/user-platform-secrets/SecretLeaseRefused',
  message: ({ lease, problem }: { lease: string; problem: string }) =>
    `the lease ${lease} cannot be renewed: ${problem}`,
});

export const PuniColumnKeyRefused = defineException({
  tag: 'puni/user-platform-secrets/ColumnKeyRefused',
  message: ({ path, version }: { path: string; version: number }) =>
    `version ${String(version)} of the secret ${path} is no key: it must be 32 random bytes in base64`,
});

export const PuniEnvelopeRefused = defineException({
  tag: 'puni/user-platform-secrets/EnvelopeRefused',
  message: ({ column, problem }: { column: string; problem: string }) =>
    `a stored value of ${column} cannot be decrypted: ${problem}`,
});

export const PuniSecretColumnMisused = defineException({
  tag: 'puni/user-platform-secrets/SecretColumnMisused',
  message: ({ column, problem }: { column: string; problem: string }) =>
    `${column} is stored encrypted or hashed, so ${problem}`,
});

import { makeRedactionPolicy, type RedactionPolicy } from 'application-exception';
import { credentialShapes } from './credential-shapes';

export const sensitiveKeys = [
  'authorization',
  'cookie',
  'password',
  'secret',
  'token',
  'apiKey',
  'credential',
] as const;

export const sensitiveText: readonly RegExp[] = [
  ...credentialShapes.map(({ pattern }) => new RegExp(pattern.source, `${pattern.flags}g`)),
  /\b(?:password|passwd|token|secret|api[_-]?key)\s*[=:]\s*\S+/giu,
];

export function createFailureRedaction(): RedactionPolicy {
  return makeRedactionPolicy({
    keys: sensitiveKeys.map((key) => new RegExp(key, 'iu')),
    patterns: [...sensitiveText],
  });
}

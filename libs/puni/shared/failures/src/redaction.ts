import type { CorjRedactPolicyInput } from 'caught-object-report-json';
import { credentialShapes } from './credential-shapes';

const sensitiveKeys = [
  'authorization',
  'cookie',
  'password',
  'secret',
  'token',
  'apiKey',
  'credential',
] as const;

const sensitiveText: readonly RegExp[] = [
  ...credentialShapes.map(({ pattern }) => new RegExp(pattern.source, `${pattern.flags}g`)),
  /\b(?:password|passwd|token|secret|api[_-]?key)\s*[=:]\s*\S+/giu,
];

/** What every failure report leaves out: properties named like a credential, and credential-shaped text. */
export const failureRedaction: CorjRedactPolicyInput = {
  keys: sensitiveKeys.map((key) => new RegExp(key, 'iu')),
  patterns: [...sensitiveText],
};

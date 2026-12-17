import { defineException } from 'application-exception';

export const PuniCacheWindowRefused = defineException({
  tag: 'puni/user-platform-verifier/CacheWindowRefused',
  message: ({ milliseconds }: { milliseconds: number }) =>
    `an introspection cache window of ${String(milliseconds)} ms is refused: give a whole number from 0 to 2000, so that a revoked grant is refused within 2 s`,
});

import { type } from 'arktype';
import { readUserPlatformConfig } from '@puni-monorepo/user-platform-config';

const declaredSettings = type({
  PUNI_FE_PORT: type('string.integer.parse').to('0 <= number <= 65535').default('3001'),
  PUNI_FE_AUTH_ORIGIN: type(/^https?:\/\/[^\s/?#@]+$/u).describe(
    "the http or https origin the fe's server reaches auth at, with no path or final slash",
  ),
  PUNI_FE_MODE: "'production' | 'development' = 'production'",
  'PUNI_FE_ASSETS?': 'string',
});

const settings = declaredSettings.narrow((given, context) => {
  if (given.PUNI_FE_MODE === 'development' || given.PUNI_FE_ASSETS !== undefined) return true;
  return context.reject({
    path: ['PUNI_FE_ASSETS'],
    expected: 'the directory the build wrote, since the mode production serves it',
  });
});

/** In development the pages are bundled from source and reload on each change. */
export function readFeSettings(variables: Readonly<Record<string, string | undefined>>) {
  const given = readUserPlatformConfig(settings, variables);
  return {
    port: given.PUNI_FE_PORT,
    authOrigin: given.PUNI_FE_AUTH_ORIGIN,
    pages:
      given.PUNI_FE_ASSETS === undefined || given.PUNI_FE_MODE === 'development'
        ? ({ mode: 'development' } as const)
        : ({ mode: 'production', directory: given.PUNI_FE_ASSETS } as const),
  };
}

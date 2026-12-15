import { type } from 'arktype';
import { PuniSettingsRefused } from './failures';

/**
 * Reads a service's settings from `variables`; throws one `PuniSettingsRefused` naming each missing
 * (empty counts) or malformed one, repeating no value, as a setting may be a secret.
 */
export function readUserPlatformConfig<Settings extends type.Any>(
  settings: Settings,
  variables: Readonly<Record<string, string | undefined>>,
): Settings['infer'] {
  const given = Object.fromEntries(
    Object.entries(variables).filter(([, value]) => value !== undefined && value !== ''),
  );
  const config: unknown = settings.onUndeclaredKey('delete')(given);
  if (!(config instanceof type.errors)) return config;
  throw new PuniSettingsRefused({
    details: {
      problems: [...config].map(({ path, expected }) => {
        const name = path[0];
        if (name === undefined) return expected;
        return `${String(name)} ${String(name) in given ? '' : 'is not set and '}must be ${expected}`;
      }),
    },
  });
}

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PuniAmbientEnvironment, PuniHostConfiguration } from '@puni-monorepo/shared-ports';

/**
 * The directory this host's puni configuration lives in: `PUNI_CONFIG_HOME`, else `puni` under
 * `XDG_CONFIG_HOME`, else `~/.config/puni`.
 */
export function hostConfigurationDirectory(
  variables: Readonly<Record<string, string | undefined>>,
): string {
  const own = variables['PUNI_CONFIG_HOME'];
  if (own !== undefined && own !== '') return own;
  const xdg = variables['XDG_CONFIG_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.config'), 'puni');
}

/** The {@link PuniHostConfiguration} of this machine: `<name>.json` in its configuration directory. */
export function createHostConfiguration(): PuniHostConfiguration {
  return {
    read(name) {
      const path = join(hostConfigurationDirectory(process.env), `${name}.json`);
      if (!existsSync(path)) return Promise.resolve(undefined);
      try {
        return Promise.resolve(JSON.parse(readFileSync(path, 'utf8')) as unknown);
      } catch (cause) {
        return Promise.reject(new Error(`the host configuration ${path} is not JSON`, { cause }));
      }
    },
  };
}

/** The {@link PuniAmbientEnvironment} of this process: its environment variables, those set. */
export function createAmbientEnvironment(): PuniAmbientEnvironment {
  return {
    variables: () =>
      Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
  };
}

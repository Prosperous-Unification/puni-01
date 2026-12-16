import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isSyntaxError } from '@puni-monorepo/shared-failures';
import type {
  PuniAmbientEnvironment,
  PuniHostConfiguration,
  PuniTomlParser,
} from '@puni-monorepo/shared-ports';
import { PuniHostConfigurationUnreadable } from './failures';

export function hostConfigurationDirectory(
  variables: Readonly<Record<string, string | undefined>>,
): string {
  const own = variables['PUNI_CONFIG_HOME'];
  if (own !== undefined && own !== '') return own;
  const xdg = variables['XDG_CONFIG_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.config'), 'puni');
}

export function createHostConfiguration(): PuniHostConfiguration {
  return {
    read(name) {
      const path = join(hostConfigurationDirectory(process.env), `${name}.json`);
      if (!existsSync(path)) return Promise.resolve(undefined);
      try {
        return Promise.resolve(JSON.parse(readFileSync(path, 'utf8')) as unknown);
      } catch (cause) {
        return Promise.reject(new PuniHostConfigurationUnreadable({ details: { path }, cause }));
      }
    },
  };
}

export function createTomlParser(): PuniTomlParser {
  return {
    parse(text) {
      try {
        return Bun.TOML.parse(text);
      } catch (caught) {
        if (!isSyntaxError(caught)) throw caught;
        return undefined;
      }
    },
  };
}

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

/** Provisioned by the host alongside the database, with an administrator-owned parent. */
export const heavyAdmissionDirectory = '/var/lib/puni-host/admission';

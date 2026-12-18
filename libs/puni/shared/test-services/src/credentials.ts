import type { PuniIds } from './contract';
import type { PuniTestService } from './services';

/** The secrets a target's shared servers are started with, kept only in its owner-only state. */
export interface PuniServiceCredentials {
  readonly keycloakAdminPassword: string;
  readonly postgresPassword: string;
}

/** A secret of `ids`, whose repository draws each from a cryptographic source. */
const secretOf = (ids: PuniIds): string => ids.unique().replaceAll('-', '');

/** New credentials for a target whose servers are not yet started. */
export function generateCredentials(ids: PuniIds): PuniServiceCredentials {
  return { keycloakAdminPassword: secretOf(ids), postgresPassword: secretOf(ids) };
}

const shownCharacters = 4;

/** Enough of `secret` to tell it from another, never more than half of it. */
function maskedSecret(secret: string): string {
  return `${secret.slice(0, Math.min(shownCharacters, Math.floor(secret.length / 2)))}…`;
}

/** The credentials as status shows them; only env and run print them whole, in URLs. */
export function maskedCredentials(credentials: PuniServiceCredentials): PuniServiceCredentials {
  return {
    keycloakAdminPassword: maskedSecret(credentials.keycloakAdminPassword),
    postgresPassword: maskedSecret(credentials.postgresPassword),
  };
}

const settingName = (setting: string): string => setting.split('=', 1)[0] ?? '';

/**
 * The `NAME=value` settings the shared server of `service` starts with: CI's, as `pinned` gives
 * them, with the generated credentials. Postgres departs from CI's env here, for the shared server
 * only: CI's server lives for one job and trusts every connection (POSTGRES_HOST_AUTH_METHOD=trust),
 * while the shared one outlives every run, so it asks for the generated password instead.
 */
export function sharedServerSettings(
  service: PuniTestService,
  pinned: readonly string[],
  credentials: PuniServiceCredentials,
): readonly string[] {
  const replaced =
    service === 'postgres'
      ? {
          names: ['POSTGRES_HOST_AUTH_METHOD', 'POSTGRES_PASSWORD'],
          added: [`POSTGRES_PASSWORD=${credentials.postgresPassword}`],
        }
      : {
          names: ['KC_BOOTSTRAP_ADMIN_PASSWORD'],
          added: [`KC_BOOTSTRAP_ADMIN_PASSWORD=${credentials.keycloakAdminPassword}`],
        };
  return [
    ...pinned.filter((setting) => !replaced.names.includes(settingName(setting))),
    ...replaced.added,
  ];
}

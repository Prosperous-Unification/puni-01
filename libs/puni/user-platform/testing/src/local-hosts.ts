import { isIP } from 'node:net';

/** What names the services of the integration tests; a service none names is started here. */
export const serviceVariables = {
  postgres: 'PUNI_TEST_POSTGRES_URL',
  keycloak: 'PUNI_TEST_KEYCLOAK_URL',
} as const;

const loopback = /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|::1?)$/u;

export function isLoopbackAddress(address: string): boolean {
  return isIP(address) !== 0 && loopback.test(address);
}

/** This machine, or a service the environment names. */
export function isLocalHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/gu, '').toLowerCase();
  if (loopback.test(name)) return true;
  return Object.values(serviceVariables).some(
    (variable) => URL.parse(process.env[variable] ?? '')?.hostname === name,
  );
}

/** A name of a domain RFC 2606 reserves, which is nobody's. */
export function isReservedName(host: string): boolean {
  return /\.(?:test|example|invalid)$/iu.test(host);
}

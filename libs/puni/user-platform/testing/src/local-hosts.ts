import { isIP } from 'node:net';
import { serviceVariables } from '@puni-monorepo/shared-test-services';

export { serviceVariables } from '@puni-monorepo/shared-test-services';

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

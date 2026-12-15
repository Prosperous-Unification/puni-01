import { isIP } from 'node:net';
import { getIP } from 'better-auth/api';

const forwardedForHeader = 'x-forwarded-for';

/** better-auth's key, in production, for a request whose client it cannot tell; auth's share it. */
const unknownCallerIp = 'no-trusted-ip';

/** Whether `entry` is an IPv4 or IPv6 address, or a range of one by its prefix length. */
export function isAddressOrRange(entry: string): boolean {
  const [address = '', prefix, ...more] = entry.split('/');
  const family = isIP(address);
  if (family === 0 || more.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/u.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * One client is one IPv6 /64: a subscriber is normally given a whole /64, so a key per address
 * would let one client pass a limit by changing addresses. IPv4 addresses count one by one.
 */
export const clientIpv6Prefix = 64;

/**
 * The IP options of better-auth: the client's address is the last in X-Forwarded-For that no
 * trusted proxy wrote, the fe's server or a host in front of it, never a range with clients in it.
 */
export function ipAddressOptionsOf(trustedProxies: readonly string[]) {
  return {
    ipAddressHeaders: [forwardedForHeader],
    trustedProxies: [...trustedProxies],
    ipv6Subnet: clientIpv6Prefix,
  };
}

/**
 * X-Forwarded-For as auth judges it: what came, with `connection`, the address the request came
 * from, at its end, as the fe's server adds its caller's. better-auth reads the header and not who
 * sent it, so what a client wrote counts only where a trusted host brought it; where none is
 * trusted, the connection's address stands alone. A request answered in process, or come by a local
 * socket, has no address of its connection, and its header is taken as it came.
 */
function forwardedForOf(
  headers: Headers,
  connection: string | undefined,
  trustedProxies: readonly string[],
): string | null {
  const given = headers.get(forwardedForHeader);
  if (connection === undefined) return given;
  return given === null || trustedProxies.length === 0 ? connection : `${given}, ${connection}`;
}

/** A copy of `headers`, with X-Forwarded-For as auth judges it. */
export function judgedHeadersOf(
  headers: Headers,
  connection: string | undefined,
  trustedProxies: readonly string[],
): Headers {
  const forwardedFor = forwardedForOf(headers, connection, trustedProxies);
  const judged = new Headers(headers);
  if (forwardedFor === null) judged.delete(forwardedForHeader);
  else judged.set(forwardedForHeader, forwardedFor);
  return judged;
}

/** The client's IP as better-auth's limiter reads it; auth's own routes and the challenge alike. */
export function clientIpOf(headers: Headers, trustedProxies: readonly string[]): string {
  const advanced = { ipAddress: ipAddressOptionsOf(trustedProxies) };
  return getIP(headers, { advanced }) ?? unknownCallerIp;
}

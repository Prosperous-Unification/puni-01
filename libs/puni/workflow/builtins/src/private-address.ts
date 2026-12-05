/** The four numbers of the IPv4 address `text`, or `undefined` when it is not one. */
function ipv4Of(text: string): readonly number[] | undefined {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9][0-9]{0,2})$/u.test(part))) {
    return undefined;
  }
  const numbers = parts.map(Number);
  return numbers.every((number) => number <= 255) ? numbers : undefined;
}

/**
 * Whether `address` is a loopback or private address written as an address, never a name:
 * IPv4 loopback (`127/8`) or a private range of RFC 1918 (`10/8`, `172.16/12`, `192.168/16`); IPv6 `::1` or
 * `fc00::/7`. A name is not an address, so it is never private: what it points at can change.
 */
export function isPrivateAddress(address: string): boolean {
  const ipv4 = ipv4Of(address);
  if (ipv4 !== undefined) {
    const [first = -1, second = -1] = ipv4;
    return (
      first === 127 ||
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168)
    );
  }
  const ipv6 = address.toLowerCase();
  if (!/^[0-9a-f:]+$/u.test(ipv6) || !ipv6.includes(':')) return false;
  if (/^(0{0,4}:){2,7}0{0,3}1$/u.test(ipv6) || ipv6 === '::1') return true;
  // The first group must have all four digits: `fc:` is 0x00fc, outside fc00::/7.
  return /^f[cd][0-9a-f]{2}:/u.test(ipv6);
}

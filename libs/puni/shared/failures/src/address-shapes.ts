/** The documentation ranges of RFC 5737, as the first three numbers of their addresses. */
const documentationRanges: readonly string[] = ['192.0.2', '198.51.100', '203.0.113'];

/** Whether an address may be written down: loopback, `0.0.0.0`, broadcast or documentation. */
function isAllowedAddress(octets: readonly number[]): boolean {
  const address = octets.join('.');
  return (
    octets[0] === 127 ||
    address === '0.0.0.0' ||
    address === '255.255.255.255' ||
    documentationRanges.includes(octets.slice(0, 3).join('.'))
  );
}

/** Four dotted numbers, not inside a longer dotted run or a word. */
const dottedQuad = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\w|\.\d)/gu;

/**
 * Whether an address is in a private range: `10/8`, `172.16/12`, `192.168/16`, or
 * `100.64/10`, the shared range a tailnet gives its devices.
 */
export function isPrivateAddress(octets: readonly number[]): boolean {
  const [first = -1, second = -1] = octets;
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127)
  );
}

/**
 * Whether `line` holds an IPv4 address literal that may not be written down, `admitted` naming
 * the further addresses that may.
 */
export function holdsAddress(
  line: string,
  admitted: (octets: readonly number[]) => boolean = () => false,
): boolean {
  return [...line.matchAll(dottedQuad)].some((match) => {
    const octets = match.slice(1, 5).map(Number);
    return octets.every((octet) => octet <= 255) && !isAllowedAddress(octets) && !admitted(octets);
  });
}

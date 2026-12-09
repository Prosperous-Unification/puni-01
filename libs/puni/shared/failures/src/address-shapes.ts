const documentationRanges: readonly string[] = ['192.0.2', '198.51.100', '203.0.113'];

/**
 * Special-purpose IPv4 blocks (IANA's registry, RFC 6890) written as whole networks, as a
 * firewall names what it refuses. They name no server, so they are not server facts.
 */
const specialPurposeBlocks: ReadonlySet<string> = new Set([
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '224.0.0.0/3',
  '224.0.0.0/4',
  '240.0.0.0/4',
]);

function isAllowedAddress(octets: readonly number[]): boolean {
  const address = octets.join('.');
  return (
    octets[0] === 127 ||
    address === '0.0.0.0' ||
    address === '255.255.255.255' ||
    documentationRanges.includes(octets.slice(0, 3).join('.'))
  );
}

const dottedQuad =
  /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?(?!\w|\.\d)/gu;

/** `100.64/10` is the shared range a tailnet gives its devices. */
export function isPrivateAddress(octets: readonly number[]): boolean {
  const [first = -1, second = -1] = octets;
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127)
  );
}

/** A network literal inside a URL or a user@host is a host followed by a path, not a network. */
function inAddress(line: string, start: number, length: number): boolean {
  const before = line.slice(0, start);
  return /(?:\/\/|@)$/u.test(before) || line[start + length] === '/';
}

export function holdsAddress(
  line: string,
  admitted: (octets: readonly number[]) => boolean = () => false,
): boolean {
  return [...line.matchAll(dottedQuad)].some((match) => {
    const octets = match.slice(1, 5).map(Number);
    if (
      match[5] !== undefined &&
      specialPurposeBlocks.has(`${octets.join('.')}/${match[5]}`) &&
      !inAddress(line, match.index, match[0].length)
    ) {
      return false;
    }
    return octets.every((octet) => octet <= 255) && !isAllowedAddress(octets) && !admitted(octets);
  });
}

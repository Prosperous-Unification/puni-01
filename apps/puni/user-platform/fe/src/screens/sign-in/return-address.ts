const returnToParameter = 'returnTo';

/**
 * Where a sign-in on a page whose query is `search` goes once done: the address it was given where
 * that is on `origin`, which is the fe's own, and the start page otherwise.
 */
export function returnAddressOf(search: string, origin: string) {
  const given = new URLSearchParams(search).get(returnToParameter);
  const target = given === null ? undefined : URL.parse(given, origin);
  if (given !== null && target?.origin === origin)
    return { address: target.href, isRefused: false };
  return { address: new URL('/', origin).href, isRefused: given !== null };
}

/** The sign-in page, which comes back to `address` once the person has signed in. */
export function signInAddressOf(address: string, more: Readonly<Record<string, string>> = {}) {
  return `/sign-in?${new URLSearchParams({ ...more, [returnToParameter]: address }).toString()}`;
}

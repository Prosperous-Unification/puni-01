/** `missing`: the name has no such record. A lookup that fails rejects instead. */
export type PuniDnsAnswer =
  | { readonly outcome: 'found'; readonly records: readonly string[] }
  | { readonly outcome: 'missing' };

export interface PuniDnsResolver {
  /** One string for each TXT record, its parts joined. */
  txt(name: string): Promise<PuniDnsAnswer>;
  /** The IPv4 and IPv6 addresses of `host`. */
  resolve(host: string): Promise<PuniDnsAnswer>;
}

export interface PuniOutboundFetch {
  /** Rejects when `url`, or a redirect from it, leads to an address that is not public. */
  fetch(url: URL, init?: RequestInit): Promise<Response>;
}

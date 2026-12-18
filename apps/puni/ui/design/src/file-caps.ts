import { PuniUiDesignFileOverCap } from './failures';

/**
 * Claude Design's cap on each file of the system that has one, by its path under --out. A kilobyte
 * is 1,000 bytes and a megabyte 1,000,000: the format does not say which it means, and the smaller
 * reading refuses a file the larger would take, never the other way round.
 */
const fileCaps: readonly { readonly path: RegExp; readonly cap: string; readonly bytes: number }[] =
  [
    { path: /^project\/tokens\.json$/u, cap: '512 KB', bytes: 512_000 },
    { path: /^project\/components\/lib\/[^/]+\.js$/u, cap: '2 MB', bytes: 2_000_000 },
    { path: /^project\/components\/bundle\.css$/u, cap: '2 MB', bytes: 2_000_000 },
    { path: /^project\/components\/bundle\.js$/u, cap: '6 MB', bytes: 6_000_000 },
    { path: /^project\/components\/[^/]+\/preview\.html$/u, cap: '256 KB', bytes: 256_000 },
    { path: /(?:^|\/)README\.md$/u, cap: '64 KB', bytes: 64_000 },
  ];

/**
 * Checks every file of the tree against its cap on the exact text that will be written, as UTF-8
 * bytes, before any is: a tokens.json past 512 KB makes the page show and compile nothing, and a
 * library or stylesheet past its cap is not loaded.
 *
 * @throws PuniUiDesignFileOverCap naming the first file over its cap, its size and the cap.
 */
export function refuseOversizedFiles(files: ReadonlyMap<string, string>): void {
  const encoder = new TextEncoder();
  for (const [file, text] of files) {
    const limit = fileCaps.find(({ path }) => path.test(file));
    if (limit === undefined) continue;
    const bytes = encoder.encode(text).byteLength;
    if (bytes > limit.bytes) {
      throw new PuniUiDesignFileOverCap({ details: { file, bytes, cap: limit.cap } });
    }
  }
}

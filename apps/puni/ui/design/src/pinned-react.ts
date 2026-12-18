import { PuniUiDesignReactNotPinned } from './failures';

/** The major of React the repository pins, which main.ts defines as it builds bundle.js. */
declare const puniPinnedReactMajor: string;

/** The version the page's React gives, or what it lacks in its place. */
function readPageReactVersion(page: { React?: { version?: unknown } | null }): string {
  // A page that skipped react19.js may hold null or undefined there; either is no React.
  if (page.React === undefined || page.React === null) return 'no window.React';
  const { version } = page.React;
  return typeof version === 'string' ? `React ${version}` : 'a window.React with no version';
}

/**
 * Throws, naming react19.js and its place before support.js, when the page's React is not the
 * pinned major. bundle-entry.ts imports this file first, for this effect alone, so that it runs
 * before any module of the kit is evaluated: the kit's examples make their elements as the bundle
 * loads, and on a React 18 page they would otherwise be made by React 18.
 */
function refuseUnpinnedReact(page: { React?: { version?: unknown } | null }): void {
  const found = readPageReactVersion(page);
  if (!found.startsWith(`React ${puniPinnedReactMajor}.`)) {
    throw new PuniUiDesignReactNotPinned({ details: { found, pinned: puniPinnedReactMajor } });
  }
}

refuseUnpinnedReact(window);

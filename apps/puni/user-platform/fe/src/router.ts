import type { ComponentType } from 'react';
import { PuniHomePage } from './screens/home/home-page';
import { PuniSignInPage } from './screens/sign-in/sign-in-page';

export interface PuniPage {
  /** A segment that starts with a colon matches any one segment. */
  readonly path: string;
  readonly title: string;
  readonly render: ComponentType;
}

/**
 * The fe's server answers a GET for each of these paths with the page and forwards every other
 * request to auth, a POST to a page's path among them; so no page takes a path auth answers by GET.
 */
const pages: readonly PuniPage[] = [
  { path: '/', title: 'Home', render: PuniHomePage },
  { path: '/sign-in', title: 'Sign in', render: PuniSignInPage },
];

export function findPage(pathname: string): PuniPage | undefined {
  const segments = pathname.split('/');
  return pages.find(({ path }) => {
    const pattern = path.split('/');
    return (
      pattern.length === segments.length &&
      pattern.every((part, index) =>
        part.startsWith(':') ? segments[index] !== '' : part === segments[index],
      )
    );
  });
}

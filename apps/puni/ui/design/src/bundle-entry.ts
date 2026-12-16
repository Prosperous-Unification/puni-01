import './pinned-react';
import * as kit from '@puni-monorepo/ui-kit';

/** The commit bundle.js was built from, which main.ts defines as it builds it. */
declare const puniSourceCommit: string;

/**
 * The body of components/bundle.js: assigns every export of the kit, its examples among them, to
 * window.PuniUi beside the commit it was built from. React, React DOM and the JSX runtime are the
 * page's globals, which react19.js sets.
 */
function installPuniUi(page: Window): void {
  Object.defineProperty(page, 'PuniUi', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: { ...kit, commit: puniSourceCommit },
  });
}

installPuniUi(window);

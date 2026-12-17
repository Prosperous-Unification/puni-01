import * as react from 'react';
import * as reactDom from 'react-dom';
import * as reactDomClient from 'react-dom/client';
import * as jsxRuntime from 'react/jsx-runtime';

/**
 * The body of components/lib/react19.js: makes React 19, React DOM 19 and its client, from the
 * repository's pins, the page's React. A canvas loads it on the line before support.js, the canvas
 * runtime, which assigns its own React 18 to both globals; React DOM 18 stores window.ReactDOM and
 * then reads window.React once, to build itself on, and everything after that reads the globals
 * afresh. So the setter of React keeps what is assigned, the object itself, which the runtime
 * assigns empty and fills later, so it is never copied or inspected; the setter of ReactDOM arms
 * one read; that read of React returns the kept value and disarms; every other read of either
 * global returns React 19. A plain assignment would be replaced by the runtime's.
 */
function installReact19(page: Window): void {
  const react19 = { ...react };
  // React DOM's exports and its client's together, so that createRoot is on the global.
  const reactDom19 = { ...reactDom, ...reactDomClient };
  let assignedReact: unknown;
  let nextReadIsReactDom = false;

  Object.defineProperty(page, 'React', {
    configurable: true,
    enumerable: true,
    get: () => {
      if (!nextReadIsReactDom) return react19;
      nextReadIsReactDom = false;
      return assignedReact;
    },
    set: (value: unknown) => {
      assignedReact = value;
    },
  });
  Object.defineProperty(page, 'ReactDOM', {
    configurable: true,
    enumerable: true,
    get: () => reactDom19,
    set: () => {
      nextReadIsReactDom = true;
    },
  });
  Object.defineProperty(page, 'ReactJSXRuntime', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: { ...jsxRuntime },
  });
}

installReact19(window);

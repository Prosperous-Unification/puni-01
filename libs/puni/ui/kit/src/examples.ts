import * as button from './components/button.examples';

/**
 * Every examples file of the kit, keyed by its path under src: each exports a camelCase constant per
 * example, holding an element, which the design app's bundle and each component's card mount by
 * name.
 */
export const examples = {
  'components/button.examples.tsx': { ...button },
};

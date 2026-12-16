import type { AxeBuilder } from '@axe-core/playwright';

/**
 * The axe rules of WCAG 2.2 AA: every rule of levels A and AA in WCAG 2.0, 2.1 and 2.2, by the tags
 * axe gives them. No rule is turned off, the page-level ones included, such as a document's title
 * and language, so a browser test opens a page that has both.
 */
export const wcag22AaAxeOptions = {
  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
} as const satisfies Parameters<AxeBuilder['options']>[0];

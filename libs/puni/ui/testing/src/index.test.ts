import { expect, test } from 'bun:test';
import * as testing from './index';

test('[p20] the axe options run the WCAG 2.2 AA rules and turn no rule off', () => {
  // Reading the index as a namespace keeps the dead-code check from calling its exports unused.
  expect(Object.keys(testing).toSorted()).toEqual([
    'PuniUiTestingChromiumAbsent',
    'chromiumInstallCommand',
    'launchChromium',
    'wcag22AaAxeOptions',
  ]);
  // Every page the kit's tests open has a title and a language, so the page-level rules stay on.
  expect(testing.wcag22AaAxeOptions).toEqual({
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
  });
});

test('[p20] a missing Chromium is named with the command that installs it', () => {
  const failure = new testing.PuniUiTestingChromiumAbsent({
    details: { playwright: '1.0.0', executable: '/browsers/chromium_headless_shell/chrome' },
  });
  expect(failure.message).toContain('no Chromium for playwright 1.0.0');
  expect(failure.message).toContain('/browsers/chromium_headless_shell/chrome');
  expect(failure.message).toContain(testing.chromiumInstallCommand);
});

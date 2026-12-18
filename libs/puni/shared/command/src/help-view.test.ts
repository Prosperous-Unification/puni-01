import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { agentMarkers, chooseHelpView, usesColor } from './help-view';

const terminal = { isTty: true, env: {} };

describe('[p10] [smoke] the help view', () => {
  test('a TTY with no agent marker gets the pretty view', () => {
    expect(chooseHelpView(terminal, undefined)).toBe('pretty');
  });

  test.each(agentMarkers)('an agent marker, %s, gets the compact view on a TTY too', (marker) => {
    expect(chooseHelpView({ isTty: true, env: { [marker]: '1' } }, undefined)).toBe('compact');
  });

  test('a missing TTY gets the compact view, and a marker set to 0 or empty marks no agent', () => {
    expect(chooseHelpView({ isTty: false, env: {} }, undefined)).toBe('compact');
    expect(
      chooseHelpView({ isTty: true, env: { CLAUDECODE: '0', PUNI_HARNESS: '' } }, undefined),
    ).toBe('pretty');
  });

  test('--help-format beats PUNI_HELP, which beats the TTY and the markers', () => {
    expect(chooseHelpView({ isTty: false, env: { PUNI_HELP: 'pretty' } }, undefined)).toBe(
      'pretty',
    );
    expect(chooseHelpView({ isTty: true, env: { PUNI_HELP: 'compact' } }, undefined)).toBe(
      'compact',
    );
    expect(chooseHelpView({ isTty: false, env: { PUNI_HELP: 'compact' } }, 'pretty')).toBe(
      'pretty',
    );
  });

  test('an unknown view is refused naming it and where it came from', () => {
    throws(() => chooseHelpView(terminal, 'fancy'), {
      message: '--help-format fancy names no help view: use pretty or compact',
    });
    throws(() => chooseHelpView({ isTty: true, env: { PUNI_HELP: 'json' } }, undefined), {
      message: 'PUNI_HELP json names no help view: use pretty or compact',
    });
  });

  test('colour shows only in the pretty view on a TTY without NO_COLOR', () => {
    expect(usesColor(terminal, 'pretty')).toBe(true);
    expect(usesColor(terminal, 'compact')).toBe(false);
    expect(usesColor({ isTty: false, env: {} }, 'pretty')).toBe(false);
    expect(usesColor({ isTty: true, env: { NO_COLOR: '1' } }, 'pretty')).toBe(false);
  });
});

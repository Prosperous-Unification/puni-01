import { PuniUsageRefused } from './failures';

/** The two layouts of a help page: `pretty` for a person at a terminal, `compact` for agents and pipes. */
export type PuniHelpView = 'pretty' | 'compact';

const helpViews: readonly PuniHelpView[] = ['pretty', 'compact'];

/**
 * Set by the agent harnesses puni knows: a tool call there may run under a pseudo-terminal, so a
 * TTY alone does not prove a person reads the page.
 */
export const agentMarkers = [
  'CLAUDECODE',
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
  'PUNI_HARNESS',
] as const;

/** Where help is printed: whether stdout is a terminal, its width, and the environment. */
export interface PuniHelpDisplay {
  readonly isTty: boolean;
  readonly columns?: number;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Help printed where nothing is known of the display: as to a pipe, compact and plain. */
export const plainDisplay: PuniHelpDisplay = { isTty: false, env: {} };

function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== '';
}

/**
 * `--help-format`, else `PUNI_HELP`, else compact when stdout is no terminal or an agent marker is
 * set to anything but `0`, else pretty.
 *
 * @throws PuniUsageRefused when the flag or `PUNI_HELP` names no view.
 */
export function chooseHelpView(display: PuniHelpDisplay, flag: string | undefined): PuniHelpView {
  const [named, source] =
    flag === undefined ? [display.env['PUNI_HELP'], 'PUNI_HELP'] : [flag, '--help-format'];
  if (isSet(named)) {
    const view = helpViews.find((candidate) => candidate === named);
    if (view === undefined) {
      throw new PuniUsageRefused({
        details: { reason: `${source} ${String(named)} names no help view: use pretty or compact` },
      });
    }
    return view;
  }
  const marked = agentMarkers.some(
    (marker) => isSet(display.env[marker]) && display.env[marker] !== '0',
  );
  if (!display.isTty || marked) return 'compact';
  return 'pretty';
}

/** Colour only in the pretty view on a terminal, and never with `NO_COLOR` set. */
export function usesColor(display: PuniHelpDisplay, view: PuniHelpView): boolean {
  return view === 'pretty' && display.isTty && !isSet(display.env['NO_COLOR']);
}

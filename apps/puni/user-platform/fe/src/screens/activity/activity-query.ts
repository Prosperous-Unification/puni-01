import { readText } from '../sign-in/ask-auth';

/** Midnight in the browser's time zone at the start of the calendar day `day` (YYYY-MM-DD). */
const startOfDay = (day: string) => new Date(`${day}T00:00:00`);

/**
 * Midnight in the browser's time zone at the start of the calendar day after `day`: a day across a
 * change of daylight saving time lasts 23 or 25 hours, not 24.
 */
function startOfNextDay(day: string): Date {
  const start = startOfDay(day);
  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
}

/** The filters filled in, as auth reads them; `to` is the first time after the last day shown. */
export function activityQueryOf(form: FormData | undefined): Readonly<Record<string, string>> {
  if (form === undefined) return {};
  const [action = '', actor = '', from = '', to = ''] = ['action', 'actor', 'from', 'to'].map(
    (name) => readText(form, name).trim(),
  );
  return {
    ...(action !== '' && { action }),
    ...(actor !== '' && { actor }),
    ...(from !== '' && { from: startOfDay(from).toISOString() }),
    ...(to !== '' && { to: startOfNextDay(to).toISOString() }),
  };
}

import { ideaSections } from '@puni-monorepo/shared-checkout';

/** Each problem with an idea's body, as a sentence to follow the record's path; none when it holds every section. */
export function judgeIdeaBody(body: string): readonly string[] {
  const lines = body.split(/\r?\n/u);
  return ideaSections.flatMap((section) => {
    const start = lines.indexOf(`## ${section}`);
    if (start === -1) return [`has no "## ${section}" section`];
    const next = lines.findIndex((line, index) => index > start && /^#{1,2} /u.test(line));
    const text = lines
      .slice(start + 1, next === -1 ? undefined : next)
      .join('')
      .trim();
    return text === '' ? [`has an empty "## ${section}" section`] : [];
  });
}

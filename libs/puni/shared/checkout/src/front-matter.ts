/** One `key: value` line of front matter, the value trimmed. */
export interface PuniFrontMatterField {
  readonly key: string;
  readonly value: string;
}

/** Parsed front matter: its fields in file order, or why the text has none it can read. */
export type PuniFrontMatter =
  | { readonly fields: readonly PuniFrontMatterField[] }
  | { readonly problem: 'absent' }
  | { readonly problem: 'malformed'; readonly line: string };

/** The text a value written in quotes stands for; one that is not whole quotes is itself. */
function readScalar(written: string): string {
  if (/^"(?:[^"\\]|\\.)*"$/u.test(written)) {
    try {
      const value: unknown = JSON.parse(written);
      if (typeof value === 'string') return value;
    } catch {
      return written;
    }
  }
  const single = /^'((?:[^']|'')*)'$/u.exec(written)?.[1];
  return single === undefined ? written : single.replaceAll("''", "'");
}

/**
 * Text YAML reads as something else, or not at all, where it is not in quotes: a character that
 * begins YAML's own syntax, `: `, a colon at the end, ` #`, or a word or number with a meaning.
 */
const unsafePlain =
  /^$|^[\s\-?:,[\]{}#&*!|>'"%@`]|:\s|:$|\s#|\s$|\p{Cc}|^(?:true|false|null|yes|no|on|off|y|n|~)$|^[+.\d][\d_.]*(?:e[+-]?\d+)?$|^0[xo][\da-f]+$|^\.(?:inf|nan)$/iu;

/** `value` as a front matter line holds it: in double quotes where YAML would read it as anything but that text. */
export function formatScalar(value: string): string {
  return unsafePlain.test(value) ? JSON.stringify(value) : value;
}

/**
 * Reads front matter that opens `text` between two `---` lines and holds one `key: value` per
 * line; a value in whole quotes is what they hold. A text that does not open with `---`, or never closes it, has none (`absent`).
 */
export function parseFrontMatter(text: string): PuniFrontMatter {
  const lines = text.split(/\r?\n/u);
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 0) return { problem: 'absent' };
  const fields: PuniFrontMatterField[] = [];
  for (const line of lines.slice(1, end)) {
    const field = /^([A-Za-z][\w-]*):(.*)$/u.exec(line);
    if (field?.[1] === undefined || field[2] === undefined) return { problem: 'malformed', line };
    fields.push({ key: field[1], value: readScalar(field[2].trim()) });
  }
  return { fields };
}

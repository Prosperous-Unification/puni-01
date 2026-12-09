import { isSyntaxError } from '@puni-monorepo/shared-failures';
export interface PuniFrontMatterField {
  readonly key: string;
  readonly value: string;
}

export type PuniFrontMatter =
  | { readonly fields: readonly PuniFrontMatterField[] }
  | { readonly problem: 'absent' }
  | { readonly problem: 'malformed'; readonly line: string };

function readScalar(written: string): string {
  if (/^"(?:[^"\\]|\\.)*"$/u.test(written)) {
    try {
      const value: unknown = JSON.parse(written);
      if (typeof value === 'string') return value;
    } catch (cause) {
      if (!isSyntaxError(cause)) throw cause;
      return written;
    }
  }
  const single = /^'((?:[^']|'')*)'$/u.exec(written)?.[1];
  return single === undefined ? written : single.replaceAll("''", "'");
}

const unsafePlain =
  /^$|^[\s\-?:,[\]{}#&*!|>'"%@`]|:\s|:$|\s#|\s$|\p{Cc}|^(?:true|false|null|yes|no|on|off|y|n|~)$|^[+.\d][\d_.]*(?:e[+-]?\d+)?$|^0[xo][\da-f]+$|^\.(?:inf|nan)$/iu;

export function formatScalar(value: string): string {
  return unsafePlain.test(value) ? JSON.stringify(value) : value;
}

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

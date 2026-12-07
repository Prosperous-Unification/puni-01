/** The line width of this repository's formatter. */
const printWidth = 100;

const indentUnit = '  ';

function holdsObject(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsObject);
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
}

function printInline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(printInline).join(', ')}]`;
  return JSON.stringify(value);
}

function print(value: unknown, indent: string, lead: number, trail: number): string {
  const inner = `${indent}${indentUnit}`;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const inline = printInline(value);
    if (!holdsObject(value) && lead + inline.length + trail <= printWidth) return inline;
    const lines = value.map(
      (element, index) =>
        `${inner}${print(element, inner, inner.length, index < value.length - 1 ? 1 : 0)}`,
    );
    return `[\n${lines.join(',\n')}\n${indent}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([key, element], index) => {
      const head = `${inner}${JSON.stringify(key)}: `;
      return `${head}${print(element, inner, head.length, index < entries.length - 1 ? 1 : 0)}`;
    });
    return `{\n${lines.join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value);
}

/** A long array of numbers, which the formatter fills several to a line, is the one layout this does not match. */
export function formatJson(value: unknown): string {
  return `${print(value, '', 0, 0)}\n`;
}

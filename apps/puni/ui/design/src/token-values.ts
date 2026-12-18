import { PuniUiDesignTokenUnwritable } from './failures';

/** The opening of a var() or Tailwind's --theme(). */
const referenceStart = /(?<![\w-])(?:var|--theme)\(/u;

/** A var() or --theme() of a value: where it starts and ends, the token it names, its fallback. */
interface PuniReference {
  readonly start: number;
  readonly end: number;
  readonly named: string;
  readonly fallback: string | undefined;
}

/**
 * The first var() or --theme() of `text`, its arguments read to the bracket that closes it, so
 * that a fallback may hold calls of its own; undefined when it holds none.
 *
 * @throws PuniUiDesignTokenUnwritable naming `token` when the call is never closed or names no
 *   custom property.
 */
function firstReference(text: string, token: string): PuniReference | undefined {
  const found = referenceStart.exec(text);
  if (found === null) return undefined;
  const open = found.index + found[0].length;
  let depth = 1;
  let comma: number | undefined;
  let index = open;
  for (; index < text.length && depth > 0; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')') depth -= 1;
    else if (text[index] === ',' && depth === 1) comma ??= index;
  }
  if (depth > 0) throw unwritable(token, `its ${found[0]} is never closed`);
  const close = index - 1;
  const named = text.slice(open, comma ?? close).trim();
  if (!/^--[\w-]+$/u.test(named)) throw unwritable(token, `${found[0]} names ${named}`);
  const fallback = comma === undefined ? undefined : text.slice(comma + 1, close).trim();
  return { start: found.index, end: index, named, fallback };
}

/** A calc() whose arguments hold no bracket. */
const innermostCalc = /(?<![\w-])calc\(([^()]*)\)/iu;

/** A number with the unit it carries, or none. */
interface Quantity {
  readonly amount: number;
  readonly unit: string;
}

function unwritable(token: string, reason: string): Error {
  return new PuniUiDesignTokenUnwritable({ details: { token, reason } });
}

/** `amount` with at most six decimals and no trailing zeros, as CSS writes a number. */
function cssNumber(amount: number): string {
  return String(Number(amount.toFixed(6)));
}

function quantityOf(text: string, token: string): Quantity {
  const found = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)$/iu.exec(text.trim());
  const [, amount, unit = ''] = found ?? [];
  if (amount === undefined) throw unwritable(token, `calc() holds ${text.trim()}, no number`);
  return { amount: Number(amount), unit: unit.toLowerCase() };
}

/** The product or quotient of two quantities, one of which carries no unit. */
function multiplied(left: Quantity, operator: string, right: Quantity, token: string): Quantity {
  if (operator === '/') {
    if (right.unit !== '' || right.amount === 0) {
      throw unwritable(token, 'calc() divides by a length or by zero');
    }
    return { amount: left.amount / right.amount, unit: left.unit };
  }
  if (left.unit !== '' && right.unit !== '') {
    throw unwritable(token, 'calc() multiplies two lengths');
  }
  return { amount: left.amount * right.amount, unit: left.unit === '' ? right.unit : left.unit };
}

/**
 * The sum or difference of two quantities of the same unit; undefined for two different units,
 * such as rem and vw, whose sum CSS computes only where it lays the page out.
 */
function added(
  left: Quantity,
  operator: string,
  right: Quantity,
  token: string,
): Quantity | undefined {
  if (left.unit !== right.unit) {
    if (left.unit !== '' && right.unit !== '') return undefined;
    throw unwritable(
      token,
      `calc() adds ${left.unit || 'a number'} to ${right.unit || 'a number'}`,
    );
  }
  const amount = operator === '+' ? left.amount + right.amount : left.amount - right.amount;
  return { amount, unit: left.unit };
}

/**
 * The literal a calc() body with no bracket in it comes to: products first, then sums; undefined
 * when it adds two different units.
 */
function calculated(body: string, token: string): string | undefined {
  // Spaces around + and - are CSS's own rule; * and / may stand without them.
  const parts = body
    .replaceAll(/\s*([*/])\s*/gu, ' $1 ')
    .trim()
    .split(/\s+/u);
  const products: (Quantity | string)[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? '';
    if (part === '*' || part === '/') {
      const left = products.pop();
      const right = quantityOf(parts[index + 1] ?? '', token);
      if (left === undefined || typeof left === 'string') {
        throw unwritable(token, `calc() has ${part} with nothing before it`);
      }
      products.push(multiplied(left, part, right, token));
      index += 1;
    } else if (part === '+' || part === '-') products.push(part);
    else products.push(quantityOf(part, token));
  }
  let [total, ...rest] = products;
  if (total === undefined || typeof total === 'string') {
    throw unwritable(token, 'calc() starts with no number');
  }
  while (rest.length > 0) {
    const [operator, right, ...after] = rest;
    if (typeof operator !== 'string' || right === undefined || typeof right === 'string') {
      throw unwritable(token, `calc(${body}) is not a sum of products`);
    }
    const sum = added(total, operator, right, token);
    if (sum === undefined) return undefined;
    total = sum;
    rest = after;
  }
  return `${cssNumber(total.amount)}${total.unit}`;
}

/**
 * The value of the token `name` with every var() and --theme() replaced by what the token it names
 * comes to, or by its fallback, and every calc() by the literal it computes to, so that Claude
 * Design, which drops a token holding calc() or var(), shows it. A calc() that adds two different
 * units, such as `calc(1rem + 2vw)`, comes to no literal and stays a calc(), the calc()s within it
 * computed, which the caller leaves out of tokens.json as a value no family reads. `values` are the
 * theme's tokens as readPuniTokens gives them; a colour, already plain there, is not resolved here.
 *
 * @throws PuniUiDesignTokenUnwritable naming the token when it names one that no declaration holds
 *   and gives no fallback, names itself, or holds a calc() that is not CSS's arithmetic.
 */
export function resolvedValue(
  name: string,
  values: ReadonlyMap<string, string>,
  trail: readonly string[] = [],
): string {
  if (trail.includes(name))
    throw unwritable(name, `it names itself: ${[...trail, name].join(' names ')}`);
  let text = values.get(name);
  if (text === undefined) throw unwritable(name, 'no declaration holds it');
  for (
    let found = firstReference(text, name);
    found !== undefined;
    found = firstReference(text, name)
  ) {
    const { start, end, named, fallback } = found;
    let replacement: string;
    if (values.has(named)) replacement = resolvedValue(named, values, [...trail, name]);
    else if (fallback !== undefined) replacement = fallback;
    else throw unwritable(name, `it names ${named}, which no declaration holds`);
    text = `${text.slice(0, start)}${replacement}${text.slice(end)}`;
  }
  for (let found = innermostCalc.exec(text); found !== null; found = innermostCalc.exec(text)) {
    const [call, body = ''] = found;
    const literal = calculated(body, name);
    if (literal === undefined) return text;
    text = `${text.slice(0, found.index)}${literal}${text.slice(found.index + call.length)}`;
  }
  return text;
}

/** A length as Claude Design reads one: a literal in px, rem, em or %, or a number taken as px. */
export function isLength(value: string): boolean {
  return /^-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%)?$/u.test(value);
}

/** A line height as Claude Design reads one: a length, or a bare number below 10. */
export function isLineHeight(value: string): boolean {
  return isLength(value) && (/[a-z%]$/u.test(value) || Number(value) < 10);
}

/** A weight as Claude Design reads one: a number from 1 to 1000. */
export function isWeight(value: string): boolean {
  return /^\d+(?:\.\d+)?$/u.test(value) && Number(value) >= 1 && Number(value) <= 1000;
}

/** A colour as Claude Design reads one: hex, or a colour function of plain numbers. */
export function isColour(value: string): boolean {
  return /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|(?:rgba?|hsla?|lab|lch|oklab|oklch|color)\((?:[\d\s.%/,+-]|none|srgb|display-p3)*\))$/iu.test(
    value,
  );
}

/** A function call, such as calc(), var() or url(), which Claude Design drops a token for. */
const anyFunction = /[\w-]\(/u;

/** A font stack as Claude Design reads one: at most 200 characters and no function. */
export function isFontStack(value: string): boolean {
  return value.length <= 200 && !anyFunction.test(value);
}

/** A shadow as Claude Design reads one: a literal of at most 400 characters, colours its only functions. */
export function isShadow(value: string): boolean {
  return value.length <= 400 && !/(?<![\w-])(?:var|calc|url)\(/iu.test(value);
}

/** Any other value as Claude Design reads one: one plain CSS value of at most 200 characters. */
export function isPlainValue(value: string): boolean {
  return value.length <= 200 && !anyFunction.test(value);
}

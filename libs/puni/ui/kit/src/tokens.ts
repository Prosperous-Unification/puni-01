import { PuniUiKitTokenUnreadable } from './failures';

/** A colour of the theme, as a plain colour value in each palette. */
export interface PuniColourToken {
  readonly kind: 'colour';
  readonly light: string;
  readonly dark: string;
  /**
   * Whether the theme gives the dark palette a value of its own through light-dark(), directly or
   * through a token it names; without one, `dark` repeats `light`.
   */
  readonly hasDarkValue: boolean;
}

/** Any other token of the theme, such as a length, a face or a shadow, as the theme writes it. */
export interface PuniValueToken {
  readonly kind: 'value';
  readonly value: string;
}

export type PuniToken = PuniColourToken | PuniValueToken;

type Palette = 'light' | 'dark';

/** A custom property a theme block declares, its value with runs of whitespace made one space. */
interface Declaration {
  readonly name: string;
  readonly value: string;
}

/** A statement of a stylesheet: a declaration or at-rule ending in `;`, or a prelude and its block. */
interface Statement {
  readonly prelude: string;
  readonly block?: string;
}

/** The namespace of Tailwind's theme whose tokens are colours. */
const colourNamespace = '--color-';

/** A function whose value differs by palette or names another token, to resolve before a colour reads. */
const substitutedFunction = /(?<![\w-])(var|light-dark)\(/iu;

/**
 * A plain colour value: a hex colour, `transparent`, or one colour function, such as oklch(), with no
 * function inside it. A named colour other than `transparent` is written as one of these.
 */
const plainColourValue =
  /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|transparent|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\))$/iu;

/** A colour keyword, such as `red` or `currentcolor`: a word alone, where a colour stands. */
const namedColour = /^[a-z]+$/iu;

function unreadableDeclaration(declaration: string, reason: string): Error {
  return new PuniUiKitTokenUnreadable({ details: { declaration, reason } });
}

/** `text` with its comments blanked out, strings kept whole. */
function uncommented(text: string): string {
  let kept = '';
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quote !== undefined) {
      kept += char;
      if (char === '\\') {
        index += 1;
        kept += text.charAt(index);
      } else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
      kept += char;
    } else if (char === '/' && text.charAt(index + 1) === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end === -1)
        throw unreadableDeclaration(text.slice(index, index + 40), 'its comment is never closed');
      kept += ' ';
      index = end + 1;
    } else kept += char;
  }
  return kept;
}

/**
 * The index of the bracket that closes the one `text` opens at `open`, skipping strings and nested
 * brackets of the same kind; undefined when none does.
 */
function closingIndex(text: string, open: number): number | undefined {
  const opening = text.charAt(open);
  const closing = opening === '(' ? ')' : '}';
  let depth = 0;
  let quote: string | undefined;
  for (let index = open; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quote !== undefined) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === opening) depth += 1;
    else if (char === closing) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return undefined;
}

/** The parts of `text` between top-level occurrences of `separator`, outside strings and brackets. */
function topLevelParts(text: string, separator: string): readonly string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quote !== undefined) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** The statements of uncommented stylesheet text, each block kept whole and unread. */
function statements(text: string): readonly Statement[] {
  const found: Statement[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quote !== undefined) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (depth === 0 && char === ';') {
      found.push({ prelude: text.slice(start, index).trim() });
      start = index + 1;
    } else if (depth === 0 && char === '{') {
      const prelude = text.slice(start, index).trim();
      const close = closingIndex(text, index);
      if (close === undefined) throw unreadableDeclaration(prelude, 'its block is never closed');
      found.push({ prelude, block: text.slice(index + 1, close) });
      index = close;
      start = close + 1;
    } else if (depth === 0 && char === '}') {
      throw unreadableDeclaration(text.slice(start, index).trim(), 'a } closes no block');
    }
  }
  const rest = text.slice(start).trim();
  return rest === '' ? found : [...found, { prelude: rest }];
}

/**
 * The custom properties `text` declares in its top-level `@theme` blocks, in order. A block nested in
 * one, such as Tailwind's `@keyframes`, holds no token and is passed over, as is all outside them.
 */
function themeDeclarations(text: string): readonly Declaration[] {
  return statements(uncommented(text))
    .filter(({ prelude, block }) => block !== undefined && /^@theme(?![\w-])/iu.test(prelude))
    .flatMap(({ block = '' }) => statements(block))
    .filter(({ prelude, block }) => block === undefined && prelude !== '')
    .map(({ prelude }) => {
      const declared = /^(--[\w-]*\*?)\s*:\s*(.*)$/su.exec(prelude);
      const [, name, value] = declared ?? [];
      if (name === undefined || value === undefined) {
        throw unreadableDeclaration(prelude, 'a theme block holds custom properties alone');
      }
      const collapsed = value.replaceAll(/\s+/gu, ' ').trim();
      if (collapsed === '') throw unreadableDeclaration(prelude, 'it has no value');
      return { name, value: collapsed };
    });
}

/**
 * The value of each token after the declarations of `texts`, in order: a later declaration wins, and
 * `initial` removes a token, or with `-*` every token of its namespace, as in Tailwind's `@theme`.
 */
function declaredValues(texts: readonly string[]): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const { name, value } of texts.flatMap(themeDeclarations)) {
    if (value === 'initial') {
      const prefix = name.endsWith('*') ? name.slice(0, -1) : undefined;
      const removed = [...values.keys()].filter((key) =>
        prefix === undefined ? key === name : key.startsWith(prefix),
      );
      for (const key of removed) values.delete(key);
    } else if (name.endsWith('*')) {
      throw unreadableDeclaration(`${name}: ${value}`, 'a namespace takes initial alone');
    } else values.set(name, value);
  }
  return values;
}

/** What a colour declaration's resolution came through, beside the text it resolved to. */
interface Resolution {
  hasDarkValue: boolean;
}

/**
 * `text` with every var() replaced by the value of the token it names, or its fallback, and every
 * light-dark() by its argument for `palette`. `trail` holds the tokens named on the way, so that a
 * token naming itself fails instead of looping.
 */
function substituted(
  text: string,
  palette: Palette,
  context: {
    readonly values: ReadonlyMap<string, string>;
    readonly declaration: string;
    readonly trail: readonly string[];
    readonly resolution: Resolution;
  },
): string {
  const found = substitutedFunction.exec(text);
  if (found === null) return text;
  const [call, name = ''] = found;
  const open = found.index + call.length - 1;
  const close = closingIndex(text, open);
  if (close === undefined)
    throw unreadableDeclaration(context.declaration, `its ${name}( is never closed`);
  const parts = topLevelParts(text.slice(open + 1, close), ',');
  let replacement: string;
  if (name.toLowerCase() === 'light-dark') {
    const [light, dark] = parts;
    if (light === undefined || dark === undefined || parts.length !== 2) {
      throw unreadableDeclaration(
        context.declaration,
        'light-dark() takes a light and a dark value',
      );
    }
    context.resolution.hasDarkValue = true;
    replacement = palette === 'light' ? light : dark;
  } else {
    const [reference = '', ...fallback] = parts;
    const named = reference.trim();
    const value = context.values.get(named);
    if (context.trail.includes(named)) {
      const cycle = [...context.trail, named].join(' names ');
      throw unreadableDeclaration(context.declaration, `it names itself: ${cycle}`);
    }
    if (value !== undefined) {
      replacement = substituted(value, palette, {
        ...context,
        trail: [...context.trail, named],
      });
    } else if (fallback.length > 0) replacement = fallback.join(',');
    else
      throw unreadableDeclaration(
        context.declaration,
        `it names ${named}, which no declaration holds`,
      );
  }
  const rest = `${text.slice(0, found.index)}${replacement}${text.slice(close + 1)}`;
  return substituted(rest, palette, context);
}

/** The plain value of the colour token `name` in `palette`: no var(), light-dark() or color-mix(). */
function plainColour(
  name: string,
  palette: Palette,
  values: ReadonlyMap<string, string>,
  resolution: Resolution,
): string {
  const declaration = `${name}: ${values.get(name) ?? ''}`;
  const plain = substituted(values.get(name) ?? '', palette, {
    values,
    declaration,
    trail: [name],
    resolution,
  }).trim();
  if (/(?<![\w-])color-mix\(/iu.test(plain)) {
    throw unreadableDeclaration(
      declaration,
      'it mixes colours with color-mix(), which readPuniTokens does not compute; write the colour it comes to',
    );
  }
  if (namedColour.test(plain) && plain.toLowerCase() !== 'transparent') {
    throw unreadableDeclaration(
      declaration,
      `it names the colour ${plain} in the ${palette} palette, which Claude Design does not read; write the colour it comes to as a hex colour or a colour function`,
    );
  }
  if (!plainColourValue.test(plain)) {
    throw unreadableDeclaration(
      declaration,
      `it comes to ${plain} in the ${palette} palette, which is no hex colour, transparent or colour function`,
    );
  }
  return plain;
}

/**
 * Every token of a Tailwind v4 theme: the `@theme` declarations of the pinned tailwindcss package's
 * default theme (its theme.css), then those of the kit's theme.css over them, as Tailwind merges
 * them, `--color-*: initial` clearing Tailwind's palettes included.
 *
 * Each colour, a token of the `--color-` namespace, comes back as a plain colour value for the light
 * and the dark palette, with no var(), light-dark() or color-mix() left in it: Claude Design drops a
 * token that holds one. var() and light-dark() are resolved; a color-mix() and a named colour other
 * than `transparent` are refused, since reading either here would need the colour spaces'
 * arithmetic, and the theme writes the colour it comes to instead.
 *
 * Every other token, a length among them, comes back as the two texts write it, var() and calc()
 * included, with only its runs of whitespace made one space; the generator of the Design System tree
 * resolves those.
 *
 * @throws PuniUiKitTokenUnreadable naming a declaration it cannot read: one that is no custom
 *   property, a colour that names a token no declaration holds, mixes colours, is a named colour
 *   other than `transparent` or comes to no plain colour, a light-dark() without two values, or a token that names itself.
 */
export function readPuniTokens({
  theme,
  defaults,
}: {
  /** The text of the kit's theme.css. */
  readonly theme: string;
  /** The text of the pinned tailwindcss package's theme.css. */
  readonly defaults: string;
}): ReadonlyMap<string, PuniToken> {
  const values = declaredValues([defaults, theme]);
  return new Map(
    [...values].map(([name, value]): [string, PuniToken] => {
      if (!name.startsWith(colourNamespace)) return [name, { kind: 'value', value }];
      const resolution: Resolution = { hasDarkValue: false };
      const light = plainColour(name, 'light', values, resolution);
      const dark = plainColour(name, 'dark', values, resolution);
      return [name, { kind: 'colour', light, dark, hasDarkValue: resolution.hasDarkValue }];
    }),
  );
}

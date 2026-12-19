import {
  type PuniDesignBreach,
  type PuniDesignCheckedId,
  puniDesignPatterns as patterns,
  readDesignFix,
} from '@puni-monorepo/ui-kit';

/** A design rule broken in a canvas file, at a line counted from 1. */
export interface PuniCanvasFinding extends PuniDesignBreach {
  readonly line: number;
}

/** A canvas file read two ways, both the length of its text so that an index keeps its line. */
interface CanvasViews {
  /** The text, comments blanked. */
  readonly whole: string;
  /** Only its CSS: style blocks and style attributes, each closed by a `;`; the rest blanked. */
  readonly css: string;
}

interface Match {
  readonly index: number;
  readonly found: string;
}

interface Declaration extends Match {
  readonly property: string;
  readonly value: string;
}

const blank = (text: string) => text.replaceAll(/[^\n]/gu, ' ');

const blankAll = (text: string, pattern: RegExp) => text.replaceAll(pattern, blank);

/** `text` as views: a .css file is all CSS; in HTML, the CSS is its style blocks and attributes. */
function readViews(path: string, text: string): CanvasViews {
  if (path.endsWith('.css')) {
    const css = blankAll(text, /\/\*[\s\S]*?\*\//gu);
    return { whole: css, css };
  }
  const whole = blankAll(text, /<!--[\s\S]*?-->/gu);
  let css = blank(whole);
  const segments = /(<style\b[^>]*>)([\s\S]*?)<\/style>|\bstyle\s*=\s*(["'])([\s\S]*?)\3/giu;
  for (const match of whole.matchAll(segments)) {
    const content = match[2] ?? match[4] ?? '';
    const start =
      match[1] === undefined
        ? match.index + match[0].length - content.length - 1
        : match.index + match[1].length;
    const end = start + content.length;
    const kept = blankAll(content, /\/\*[\s\S]*?\*\//gu);
    css = `${css.slice(0, start)}${kept};${css.slice(end + 1)}`;
  }
  return { whole, css };
}

function matchAll(text: string, pattern: RegExp): readonly Match[] {
  const global = new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`);
  return [...text.matchAll(global)].map((match) => ({ index: match.index, found: match[0] }));
}

/** The declarations of `css`, each `property: value` up to its `;` or `}`. */
function readDeclarations(css: string): readonly Declaration[] {
  return [...css.matchAll(/(?<![\w-])(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]*)(?=[;}])/giu)].map(
    (match) => {
      const property = (match[1] ?? '').toLowerCase();
      const value = (match[2] ?? '').replace(/!important/iu, '').trim();
      return { index: match.index, found: `${property}: ${value}`, property, value };
    },
  );
}

/** The words of `value` outside var(), url() and function names, which name colours if any. */
function readColourWords(value: string): readonly string[] {
  const bare = value.replaceAll(/var\(--[\w-]+\)|url\([^)]*\)/giu, ' ');
  const words = [...bare.matchAll(/(?<![\w#-])[a-z][\w-]*(?![\w(-])/giu)].map(([word]) => word);
  const allowed: readonly string[] = patterns.colourKeywords;
  return words.filter((word) => !allowed.includes(word.toLowerCase()));
}

/** Whether the value of a colour-only property names a variable other than a colour role. */
const namesOtherVariable = (property: string, value: string) =>
  /^(?:color|.+-color|fill|stroke)$/u.test(property) && /var\(--(?!color-)[\w-]+/u.test(value);

/** Whether `value` of a scaled property holds a length or number outside the theme's variables. */
function breaksScales(property: string, value: string): boolean {
  const rest = value.replaceAll(patterns.scaleVariable, ' ');
  if (patterns.lengthLiteral.test(rest.replaceAll(/(?<![\w.])0+(?:\.0+)?[a-z%]+/giu, ' ')))
    return true;
  const numbers = matchAll(rest, patterns.numberLiteral);
  return property === 'line-height' && numbers.some(({ found }) => Number(found) !== 0);
}

/**
 * Each check of a canvas file, by the rule it decides: what it finds in the file's views. The
 * patterns are the kit's, in design-patterns.ts.
 */
const canvasChecks: readonly (readonly [
  PuniDesignCheckedId,
  (views: CanvasViews) => readonly Match[],
])[] = [
  ['no-typed-symbols', ({ whole }) => matchAll(whole, patterns.typedSymbol)],
  ['no-decoration', ({ css }) => matchAll(css, patterns.decorationCss)],
  [
    'theme-colours',
    ({ css }) => [
      ...matchAll(css, patterns.colourLiteral),
      ...readDeclarations(css).filter(
        ({ property, value }) =>
          patterns.colourProperty.test(property) &&
          (readColourWords(value).length > 0 || namesOtherVariable(property, value)),
      ),
    ],
  ],
  [
    'one-typeface',
    ({ css }) =>
      readDeclarations(css).filter(
        ({ property, value }) =>
          (property === 'font-family' && !patterns.fontFamilyValue.test(value)) ||
          (property === 'font' && !/var\(--font-|^(?:inherit|initial|unset)$/u.test(value)),
      ),
  ],
  [
    'theme-scales',
    ({ css }) =>
      readDeclarations(css).filter(
        ({ property, value }) =>
          patterns.scaledProperty.test(property) && breaksScales(property, value),
      ),
  ],
  ['kit-icons', ({ whole }) => matchAll(whole, patterns.inlineSvg)],
  ['motion-on-change', ({ whole }) => matchAll(whole, patterns.scrollReveal)],
  ['role-names', ({ css }) => matchAll(css, patterns.moodName)],
];

/** The rules `puni dash ui design-check` decides. */
export const canvasCheckedRules: readonly string[] = canvasChecks.map(([rule]) => rule);

/**
 * The design rules the canvas file at `path`, an artboard (.dc.html or .html) or a stylesheet
 * (.css), breaks in `text`, in the order of its lines: typed symbols in its text, and in its CSS
 * gradients, glows and pulses, colours that are not var(--color-*), faces that are not
 * var(--font-*), lengths off the spacing, radius and text scales, inline `<svg>` icons,
 * scroll-reveal and custom properties named by a mood.
 */
export function checkCanvasText(path: string, text: string): readonly PuniCanvasFinding[] {
  const views = readViews(path, text);
  const lineAt = (index: number) => text.slice(0, index).split('\n').length;
  return canvasChecks
    .flatMap(([rule, check]) =>
      check(views).map(({ index, found }) => ({
        rule,
        found: found.trim(),
        line: lineAt(index),
      })),
    )
    .toSorted((one, other) => one.line - other.line);
}

/** A finding as the command prints it: `path:line: rule-id: found breaks it; fix`. */
export function formatCanvasFinding(
  path: string,
  { line, rule, found }: PuniCanvasFinding,
): string {
  return `${path}:${String(line)}: ${rule}: ${found} breaks it; ${readDesignFix(rule)}`;
}

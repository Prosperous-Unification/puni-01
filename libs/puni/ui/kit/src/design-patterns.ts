import type { PuniDesignCheckedId } from './design-rules';

/** A place a check found a design rule broken: the rule, and the text that breaks it. */
export interface PuniDesignBreach {
  readonly rule: PuniDesignCheckedId;
  readonly found: string;
}

/**
 * Tailwind's named palettes. The theme clears Tailwind's default colours, after which a utility of
 * one of these, or of white or black, yields no CSS and no warning.
 */
const palettes = [
  ...['slate', 'gray', 'zinc', 'neutral', 'stone', 'mauve', 'olive', 'mist', 'taupe'],
  ...['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky'],
  ...['blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'],
];

/** The utilities that take a colour; `transparent` and `current` are no default colour. */
const colourUtilities = [
  ...['bg', 'text', 'border', 'border-[xytrblse]', 'ring', 'ring-offset', 'inset-ring'],
  ...['outline', 'fill', 'stroke', 'divide', 'decoration', 'accent', 'caret', 'placeholder'],
  ...['shadow', 'inset-shadow', 'drop-shadow', 'from', 'via', 'to'],
];

const moodWords = ['quiet', 'soft', 'calm', 'subtle', 'gentle', 'loud', 'bold-?ish', 'vibrant'];

/**
 * What the design checks match, the one home of each pattern: ESLint's `puni/design-rules`, the
 * kit's tests and `puni dash ui design-check` all read them here. The utility patterns match one
 * Tailwind utility with its variants and `!` taken off; only scaleVariable, which a check cuts
 * out of a value, has the global flag.
 */
export const puniDesignPatterns = {
  typedSymbol: /\p{Extended_Pictographic}|[·•→←↑↓↔⟶⟵➜➔⇒⇐]/u,
  /** Gradients and their stops, blur, drop and text shadows, and pulsing. */
  decorationUtility:
    /^(?:bg-(?:linear|radial|conic|gradient)(?:-|$)|(?:from|via|to)-|animate-(?:pulse|ping)$|(?:backdrop-)?blur(?:-|$)|drop-shadow(?:-|$)|text-shadow(?:-|$))/u,
  /**
   * A utility of spacing, size, radius, text size or leading with an arbitrary value; the value
   * breaks the scales when it holds a length literal. Line widths, such as the focus ring's
   * `ring-[3px]`, and selector variants such as `has-[>svg]:` are no step of these scales.
   */
  scaledArbitrary:
    /^(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|w|h|size|min-[wh]|max-[wh]|basis|inset(?:-[xy])?|top|right|bottom|left|start|end|rounded(?:-(?:[tlbrse]|tl|tr|bl|br|ss|se|es|ee))?|text|leading)-\[([^\]]+)\]$/u,
  lengthLiteral:
    /(?<![\w.#-])-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%|vh|vw|vmin|vmax|ch|ex|pt|pc|cm|mm|in|lh|rlh|[sld]v[hw]|cq[whib])(?![\w-])/iu,
  /** A number with no unit, which line-height takes as a length of its own. */
  numberLiteral: /(?<![\w.#-])-?(?:\d+\.?\d*|\.\d+)(?![\w%.-])/u,
  defaultColourUtility: new RegExp(
    `^(?:${colourUtilities.join('|')})-(?:white|black|(?:${palettes.join('|')})-(?:50|[1-9]00|950))(?:/[\\w.]+)?$`,
    'u',
  ),
  /** A colour written as a hex, rgb, hsl, oklch or lab literal. */
  colourLiteral:
    /(?<![\w&.])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/iu,
  /** The faces the theme declares as --font-*; kit tests hold theme.css to this list. */
  themeFaces: ['body', 'display', 'mono'],
  fontWeights: [
    ...['thin', 'extralight', 'light', 'normal', 'medium', 'semibold', 'bold', 'extrabold'],
    'black',
  ],
  /** `font-` utilities that set no face. */
  fontOther: /^font-(?:stretch|features)-/u,
  moodName: new RegExp(`--[\\w-]*?(?:${moodWords.join('|')})[\\w-]*`, 'u'),
  /** CSS that draws a gradient, a blur or a shadow of text or shape, or a pulse. */
  decorationCss:
    /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(|text-shadow\s*:|filter\s*:[^;}"]*\b(?:blur|drop-shadow)\(|@keyframes\s+[\w-]*(?:pulse|ping|glow)/iu,
  scrollReveal:
    /IntersectionObserver|animation-timeline\s*:\s*(?:view|scroll)\(|\b(?:view|scroll)-timeline\b|\bdata-aos\b/iu,
  inlineSvg: /<svg\b/iu,
  /** The CSS properties whose lengths come from the spacing, radius and text scales. */
  scaledProperty:
    /^(?:(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|(?:row-|column-)?gap|border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius|font-size|line-height)$/u,
  /** A theme variable a scaled property takes its length from, and a multiple of it. */
  scaleVariable:
    /(?:-?[\d.]+\s*\*\s*)?var\(--(?:spacing|radius(?:-[\w-]+)?|text-[\w-]+|leading-[\w-]+)\)(?:\s*\*\s*-?[\d.]+)?/gu,
  colourProperty:
    /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|outline(?:-color)?|fill|stroke|box-shadow|text-decoration(?:-color)?|caret-color|accent-color|column-rule(?:-color)?)$/u,
  /** The words a colour property may hold beside var(--color-*): none of them is a colour. */
  colourKeywords: [
    ...['transparent', 'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'none', 'auto'],
    ...['solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'inset', 'outset', 'hidden'],
    ...['thin', 'medium', 'thick', 'repeat', 'no-repeat', 'repeat-x', 'repeat-y', 'round'],
    ...['space', 'center', 'top', 'bottom', 'left', 'right', 'cover', 'contain', 'fixed'],
    ...['scroll', 'local', 'border-box', 'padding-box', 'content-box', 'underline', 'wavy'],
  ],
  fontFamilyValue: /^(?:var\(--font-[\w-]+\)|inherit|initial|unset)$/u,
} as const;

/** `token`, one class of a class list, without its variants and its `!`. */
function readUtility(token: string): string {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if (character === '[' || character === '(') depth += 1;
    if (character === ']' || character === ')') depth -= 1;
    if (character === ':' && depth === 0) start = index + 1;
  }
  return token.slice(start).replace(/^!|!$/gu, '');
}

/** The rule `utility` breaks, if it breaks one a class list can. */
function judgeUtility(utility: string): PuniDesignCheckedId | undefined {
  const bare = utility.replace(/^-/u, '');
  const patterns = puniDesignPatterns;
  if (patterns.decorationUtility.test(bare)) return 'no-decoration';
  if (patterns.defaultColourUtility.test(bare)) return 'theme-colours';
  const arbitrary = /\[([^\]]+)\]/u.exec(bare)?.[1];
  if (arbitrary !== undefined && patterns.colourLiteral.test(arbitrary)) return 'theme-colours';
  const scaled = patterns.scaledArbitrary.exec(bare)?.[1];
  if (scaled !== undefined && patterns.lengthLiteral.test(scaled)) return 'theme-scales';
  const face = /^font-(.+)$/u.exec(bare)?.[1];
  const known = [...patterns.themeFaces, ...patterns.fontWeights];
  if (face !== undefined && !known.some((name) => name === face) && !patterns.fontOther.test(bare))
    return 'one-typeface';
  return undefined;
}

/**
 * The design rules `classList`, a string of Tailwind classes, breaks: gradients, glows and pulse;
 * arbitrary lengths off the scales; faces the theme does not give; colours outside the theme.
 */
export function findClassBreaches(classList: string): readonly PuniDesignBreach[] {
  return classList
    .split(/\s+/u)
    .filter((token) => token !== '')
    .flatMap((found) => {
      const rule = judgeUtility(readUtility(found));
      return rule === undefined ? [] : [{ rule, found }];
    });
}

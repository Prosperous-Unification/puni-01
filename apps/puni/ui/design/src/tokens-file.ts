import type { PuniToken } from '@puni-monorepo/ui-kit';
import {
  PuniUiDesignOverCap,
  PuniUiDesignTokenUnplaced,
  PuniUiDesignTokenUnwritable,
} from './failures';
import {
  isColour,
  isFontStack,
  isLength,
  isLineHeight,
  isPlainValue,
  isShadow,
  isWeight,
  resolvedValue,
} from './token-values';

/** Where a token of the theme goes in tokens.json, or why it stays out of it. */
type Placement =
  | { readonly kind: 'colour' }
  | { readonly kind: 'family'; readonly family: string; readonly form: ValueForm }
  | { readonly kind: 'face'; readonly key: string }
  | { readonly kind: 'style'; readonly size: string }
  | { readonly kind: 'line-height'; readonly size: string }
  | { readonly kind: 'left-out'; readonly reason: string };

/** A shape Claude Design reads a value of a family in, and its name for a failure. */
interface ValueForm {
  readonly fits: (value: string) => boolean;
  readonly name: string;
}

const length: ValueForm = { fits: isLength, name: 'a length in px, rem, em or %, or a number' };
const lineHeight: ValueForm = { fits: isLineHeight, name: 'a length or a number below 10' };
const weight: ValueForm = { fits: isWeight, name: 'a weight from 1 to 1000' };
const shadow: ValueForm = { fits: isShadow, name: 'a shadow of at most 400 characters' };
const plain: ValueForm = { fits: isPlainValue, name: 'one plain value of at most 200 characters' };

const noMotionFamily = 'Claude Design has no family for motion';

/**
 * Every namespace of the theme, Tailwind's defaults at the pinned tailwindcss version and the kit's
 * own, and where its tokens go, first match winning. A token of no namespace here fails the build,
 * so that a new Tailwind or a new kit token is placed on purpose.
 */
const namespaces: readonly (readonly [RegExp, (match: RegExpExecArray) => Placement])[] = [
  [/^--color-/u, () => ({ kind: 'colour' })],
  [/^--font-weight-/u, () => ({ kind: 'family', family: 'weight', form: weight })],
  [/^--font-([a-z\d]+(?:-[a-z\d]+)*)$/u, ([, key = '']) => ({ kind: 'face', key })],
  [/^--text-shadow-/u, () => ({ kind: 'family', family: 'shadow', form: shadow })],
  [
    /^--text-([a-z\d]+(?:-[a-z\d]+)*)(--line-height)?$/u,
    ([, size = '', height]) => ({ kind: height === undefined ? 'style' : 'line-height', size }),
  ],
  [/^--spacing$/u, () => ({ kind: 'family', family: 'spacing', form: length })],
  [/^--radius(?:-|$)/u, () => ({ kind: 'family', family: 'radius', form: length })],
  [
    /^--(?:shadow|drop-shadow)(?:-|$)|^--inset-shadow-/u,
    () => ({ kind: 'family', family: 'shadow', form: shadow }),
  ],
  [/^--tracking-/u, () => ({ kind: 'family', family: 'tracking', form: length })],
  [/^--leading-/u, () => ({ kind: 'family', family: 'leading', form: lineHeight })],
  [/^--breakpoint-/u, () => ({ kind: 'family', family: 'breakpoint', form: length })],
  [/^--container-/u, () => ({ kind: 'family', family: 'container', form: length })],
  [/^--blur(?:-|$)/u, () => ({ kind: 'family', family: 'blur', form: length })],
  [/^--perspective-/u, () => ({ kind: 'family', family: 'perspective', form: length })],
  [/^--aspect-/u, () => ({ kind: 'family', family: 'aspect', form: plain })],
  [/^--ease-/u, () => ({ kind: 'left-out', reason: `an easing, and ${noMotionFamily}` })],
  [/^--animate-/u, () => ({ kind: 'left-out', reason: `an animation, and ${noMotionFamily}` })],
  [
    /^--default-/u,
    () => ({
      kind: 'left-out',
      reason: "Tailwind's default font or transition of every element, which no family holds",
    }),
  ],
  [
    /^--max-width-prose$/u,
    () => ({ kind: 'left-out', reason: 'a measure in ch for prose, which no family holds' }),
  ],
];

/** Where `name` goes. @throws PuniUiDesignTokenUnplaced when no namespace holds it. */
function placementOf(name: string): Placement {
  for (const [pattern, place] of namespaces) {
    const match = pattern.exec(name);
    if (match !== null) return place(match);
  }
  throw new PuniUiDesignTokenUnplaced({ details: { token: name } });
}

/** The names Claude Design gives a token, which tokens.json uses without the leading dashes. */
const tokenName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;

/**
 * Claude Design's caps on what tokens.json counts; past one the page shows and compiles nothing and
 * says nothing. The cap on its bytes is refuseOversizedFiles's, on the text as written.
 */
const caps = {
  themes: 8,
  colours: 600,
  faces: 12,
  families: 12,
  groups: 12,
  styles: 80,
  tokensInFamily: 60,
  usage: 1000,
} as const;

function refuseOverCap(what: string, count: number, cap: number): void {
  if (count > cap) throw new PuniUiDesignOverCap({ details: { what, count, cap } });
}

const colour: ValueForm = {
  fits: isColour,
  name: 'a hex colour or a colour function of plain numbers',
};
const fontStack: ValueForm = {
  fits: isFontStack,
  name: 'a font stack of at most 200 characters with no function',
};

/**
 * Why Claude Design cannot read `value` as `form`, which it would drop the token for without a
 * message, such as a length in vw or ch; undefined when it can.
 */
function unfitReason(value: string, form: ValueForm): string | undefined {
  return form.fits(value)
    ? undefined
    : `it comes to ${value}, which is not ${form.name} that Claude Design reads`;
}

/** Where tokens.json says it comes from: Claude Design's meta for a repository. */
export interface PuniTokensMeta {
  readonly source: 'github';
  readonly repo: string;
  readonly ref: string;
  readonly package: string;
  readonly paths: { readonly tokens: readonly string[] };
  readonly components: readonly string[];
  readonly synced: string;
}

/** A token of the theme kept out of tokens.json, and why; tokens.css still holds it. */
export interface PuniLeftOutToken {
  readonly token: string;
  readonly reason: string;
}

interface FamilyToken {
  readonly name: string;
  readonly value: string;
  readonly usage: string;
}

/** tokens.json's content, and the tokens it leaves out. */
export interface PuniTokensFile {
  readonly json: Readonly<Record<string, unknown>>;
  readonly leftOut: readonly PuniLeftOutToken[];
}

/** The theme's tokens as resolvedValue reads them: a colour by its light value. */
function valuesOf(tokens: ReadonlyMap<string, PuniToken>): ReadonlyMap<string, string> {
  return new Map(
    [...tokens].map(([name, token]) => [name, token.kind === 'colour' ? token.light : token.value]),
  );
}

/**
 * The type family: the faces, and the one group Kit of a style per --text-<size>. A style whose
 * font size or line height Claude Design cannot read is dropped whole, as the page would drop it,
 * and the tokens of it the theme declares are left out with the reason. The font size is read
 * first, so a size the page cannot read drops its style before any line height is looked up.
 *
 * @throws PuniUiDesignTokenUnwritable when no --font-body or no readable --font-weight-normal
 *   leaves the group Kit without its face or its weight, or when a style with a readable font
 *   size has no line height.
 */
function typeFamily(
  faces: ReadonlyMap<string, string>,
  sizes: readonly string[],
  values: ReadonlyMap<string, string>,
): {
  readonly type: {
    readonly fonts: readonly string[];
    readonly families: Readonly<Record<string, string>>;
    readonly groups: readonly {
      name: string;
      family: string;
      styles: readonly { usage: string }[];
    }[];
  };
  readonly leftOut: readonly PuniLeftOutToken[];
} {
  if (!faces.has('body')) {
    throw new PuniUiDesignTokenUnwritable({
      details: {
        token: '--font-body',
        reason:
          'the type group Kit is set in body, which no declaration holds in a form Claude Design reads',
      },
    });
  }
  // Every style of the group Kit is set at the normal weight.
  const normalWeight = '--font-weight-normal';
  const weightValue = resolvedValue(normalWeight, values);
  const weightProblem = unfitReason(weightValue, weight);
  if (weightProblem !== undefined) {
    throw new PuniUiDesignTokenUnwritable({
      details: { token: normalWeight, reason: weightProblem },
    });
  }
  const leftOut: PuniLeftOutToken[] = [];
  const styles = sizes.flatMap((size) => {
    const sizeToken = `--text-${size}`;
    const heightToken = `--text-${size}--line-height`;
    // The style's tokens the theme declares, each left out with the style when it is dropped.
    const declared = [sizeToken, heightToken].filter((token) => values.has(token));
    const dropStyle = (problem: string): [] => {
      const reason = `the style text-${size} is dropped whole: ${problem}`;
      leftOut.push(...declared.map((token) => ({ token, reason })));
      return [];
    };
    // The font size first: one the page cannot read drops the style whatever its line height,
    // which it may not declare, as --text-fluid: 2vw declares none.
    const fontSize = resolvedValue(sizeToken, values);
    const sizeProblem = unfitReason(fontSize, length);
    if (sizeProblem !== undefined) return dropStyle(sizeProblem);
    const height = resolvedValue(heightToken, values);
    const heightProblem = unfitReason(height, lineHeight);
    if (heightProblem !== undefined) return dropStyle(heightProblem);
    return [
      {
        name: `text-${size}`,
        fontSize,
        lineHeight: height,
        fontWeight: Number(weightValue),
        usage: `The kit's text-${size}: the theme's size and line height at the normal weight.`,
      },
    ];
  });
  refuseOverCap('entries of type.families', faces.size, caps.faces);
  refuseOverCap('type groups', 1, caps.groups);
  refuseOverCap('type styles', styles.length, caps.styles);
  return {
    type: {
      fonts: [],
      families: Object.fromEntries(faces),
      groups: [{ name: 'Kit', family: 'body', styles }],
    },
    leftOut,
  };
}

/**
 * tokens.json from the theme's tokens, as readPuniTokens gives them: `name`, the title, and
 * `version` 1 first, then `meta` and the families, every one a list. Each token is named by its
 * custom property without the leading dashes; a value is resolved to a literal Claude Design reads.
 * The easing, animation, element default and prose measure tokens are left out with a reason, and
 * so is a token whose literal its family cannot read, such as a length in vw or ch or a calc() of
 * two units, which the page would drop without a message: tokens.css keeps it, and the build goes on.
 *
 * @throws PuniUiDesignTokenUnplaced naming a token of no namespace it knows.
 * @throws PuniUiDesignTokenUnwritable naming a token whose value comes to no literal, such as a
 *   var() of no declaration, or a type group with no face or weight it can be set in.
 * @throws PuniUiDesignOverCap naming what is over one of Claude Design's caps.
 */
export function tokensFile({
  title,
  tokens,
  meta,
}: {
  readonly title: string;
  readonly tokens: ReadonlyMap<string, PuniToken>;
  readonly meta: PuniTokensMeta;
}): PuniTokensFile {
  const values = valuesOf(tokens);
  const colours: { name: string; value: { light: string; dark: string }; usage: string }[] = [];
  const faces = new Map<string, string>();
  const sizes: string[] = [];
  const families = new Map<string, FamilyToken[]>();
  const leftOut: PuniLeftOutToken[] = [];
  for (const [name, token] of tokens) {
    const placement = placementOf(name);
    const bare = name.slice(2);
    if (!tokenName.test(bare)) {
      throw new PuniUiDesignTokenUnwritable({
        details: { token: name, reason: `Claude Design names a token by ${tokenName.source}` },
      });
    }
    if (placement.kind === 'colour') {
      if (token.kind !== 'colour')
        throw new PuniUiDesignTokenUnplaced({ details: { token: name } });
      const problem = unfitReason(token.light, colour) ?? unfitReason(token.dark, colour);
      if (problem === undefined) {
        colours.push({
          name: bare,
          value: { light: token.light, dark: token.dark },
          usage: `The kit's ${name.slice('--color-'.length)} role, in each palette.`,
        });
      } else leftOut.push({ token: name, reason: problem });
    } else if (placement.kind === 'face') {
      const stack = resolvedValue(name, values);
      const problem = unfitReason(stack, fontStack);
      if (problem === undefined) faces.set(placement.key, stack);
      else leftOut.push({ token: name, reason: problem });
    } else if (placement.kind === 'style') sizes.push(placement.size);
    else if (placement.kind === 'family') {
      const value = resolvedValue(name, values);
      const problem = unfitReason(value, placement.form);
      if (problem === undefined) {
        const family = families.get(placement.family) ?? [];
        family.push({
          name: bare,
          value,
          usage: `The theme's ${name}, as the kit's utilities read it.`,
        });
        families.set(placement.family, family);
      } else leftOut.push({ token: name, reason: problem });
    } else if (placement.kind === 'left-out')
      leftOut.push({ token: name, reason: placement.reason });
  }
  refuseOverCap('themes', 2, caps.themes);
  refuseOverCap('colours', colours.length, caps.colours);
  refuseOverCap('families beside color and type', families.size, caps.families);
  for (const [family, list] of families)
    refuseOverCap(`tokens in ${family}`, list.length, caps.tokensInFamily);
  const { type, leftOut: droppedStyles } = typeFamily(faces, sizes, values);
  leftOut.push(...droppedStyles);
  const json = {
    name: title,
    version: 1,
    meta,
    color: {
      themes: [
        { id: 'light', name: 'Light' },
        { id: 'dark', name: 'Dark' },
      ],
      tokens: colours,
    },
    type,
    ...Object.fromEntries([...families].map(([family, list]) => [family, { tokens: list }])),
  };
  const usages = [
    ...colours,
    ...[...families.values()].flat(),
    ...type.groups.flatMap(({ styles }) => styles),
  ].map(({ usage }) => usage.length);
  refuseOverCap('characters of usage in one token', Math.max(0, ...usages), caps.usage);
  return { json, leftOut };
}

/**
 * The lines the command prints for the tokens tokens.json leaves out, one a token with its reason,
 * which the README lists too.
 */
export function leftOutReport(leftOut: readonly PuniLeftOutToken[]): readonly string[] {
  return leftOut.map(
    ({ token, reason }) => `left out of tokens.json, kept in tokens.css: ${token}, ${reason}`,
  );
}

/**
 * tokens.css, every token of the theme: line 1 names the title, each run of white space in it one
 * space, and ends in the words Claude Design takes a file over by; then the colours in the light
 * palette for :root and data-theme light, the dark palette for data-theme dark, and every other
 * token, resolved as resolvedValue gives it, for :root.
 */
export function tokensStylesheet({
  title,
  tokens,
}: {
  readonly title: string;
  readonly tokens: ReadonlyMap<string, PuniToken>;
}): string {
  const values = valuesOf(tokens);
  const declarations = (palette: 'light' | 'dark') =>
    [...tokens].flatMap(([name, token]) =>
      token.kind === 'colour' ? [`  ${name}: ${token[palette]};`] : [],
    );
  const rest = [...tokens].flatMap(([name, token]) =>
    token.kind === 'colour' ? [] : [`  ${name}: ${resolvedValue(name, values)};`],
  );
  return [
    `/* ${title.replaceAll(/\s+/gu, ' ').trim()} — generated from tokens.json */`,
    ':root, [data-theme="light"] {',
    ...declarations('light'),
    '}',
    '[data-theme="dark"] {',
    ...declarations('dark'),
    '}',
    ':root {',
    ...rest,
    '}',
    '',
  ].join('\n');
}

import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as kit from './index';

const source = import.meta.dir;

type Palette = 'light' | 'dark';
const palettes: readonly Palette[] = ['light', 'dark'];

/** The colour roles every theme declares, each with the role of the text that sits on it, if any. */
const roles: readonly { readonly role: string; readonly foreground?: string }[] = [
  { role: 'background', foreground: 'foreground' },
  ...[
    ...['card', 'popover', 'primary', 'secondary', 'muted', 'accent'],
    ...['destructive', 'success', 'warning'],
  ].map((role) => ({ role, foreground: `${role}-foreground` })),
  { role: 'border' },
  { role: 'input' },
  { role: 'ring' },
];

/** Every role's name, its foreground's included. */
const roleNames = roles.flatMap(({ role, foreground }) =>
  foreground === undefined ? [role] : [role, foreground],
);

/** WCAG 2.2 AA's least contrast for text of normal size, success criterion 1.4.3. */
const aaContrast = 4.5;

/** The texts readPuniTokens takes: the kit's theme.css and the pinned Tailwind's default theme. */
function themeTexts(): { readonly theme: string; readonly defaults: string } {
  return {
    theme: readFileSync(join(source, 'theme.css'), 'utf8'),
    defaults: readFileSync(Bun.resolveSync('tailwindcss/theme.css', source), 'utf8'),
  };
}

/** The custom properties `text` declares, read by a pattern apart from readPuniTokens. */
function declaredNames(text: string): readonly string[] {
  return [...text.matchAll(/^\s*(--[\w-]+)\s*:/gmu)].map(([, name = '']) => name);
}

/** `theme` with the declaration of `name` replaced by `value`. */
function themeWith(theme: string, name: string, value: string): string {
  const declaration = new RegExp(`(?<![\\w-])${name}\\s*:[^;]*;`, 'u');
  expect([name, declaration.test(theme)]).toEqual([name, true]);
  return theme.replace(declaration, `${name}: ${value};`);
}

/** The colour of `role` in `tokens`, which the case fails on when it is no colour. */
function roleColour(tokens: ReadonlyMap<string, kit.PuniToken>, role: string): kit.PuniColourToken {
  const token = tokens.get(`--color-${role}`);
  if (token?.kind !== 'colour') throw new Error(`--color-${role} is no colour token`);
  return token;
}

/** A colour as sRGB channels from 0 to 1, clipped to sRGB's gamut, with its alpha. */
interface Channels {
  readonly rgb: readonly number[];
  readonly alpha: number;
}

type Matrix = readonly (readonly number[])[];

/** `matrix` times the column `vector`. */
function multiplied(matrix: Matrix, vector: readonly number[]): readonly number[] {
  return matrix.map((row) =>
    row.reduce((sum, cell, index) => sum + cell * (vector[index] ?? 0), 0),
  );
}

/** CSS Color 4's matrices, from the conversions of its sample code. */
const linearSrgbFromXyzD65: Matrix = [
  [3.240_969_941_904_522_6, -1.537_383_177_570_094, -0.498_610_760_293_003_4],
  [-0.969_243_636_280_879_6, 1.875_967_501_507_720_2, 0.041_555_057_407_175_59],
  [0.055_630_079_696_993_66, -0.203_976_958_888_976_52, 1.056_971_514_242_878_6],
];
const xyzD65FromXyzD50: Matrix = [
  [0.955_473_421_488_075, -0.023_098_454_948_764_71, 0.063_259_243_200_570_72],
  [-0.028_369_709_333_863_7, 1.009_995_398_081_304_1, 0.021_041_441_191_917_323],
  [0.012_314_014_864_481_998, -0.020_507_649_298_898_964, 1.330_365_926_242_124],
];
const xyzD65FromLinearP3: Matrix = [
  [0.486_570_948_648_216_2, 0.265_667_693_169_093_06, 0.198_217_285_234_362_47],
  [0.228_974_564_069_748_8, 0.691_738_521_836_506_4, 0.079_286_914_093_745],
  [0, 0.045_113_381_858_902_64, 1.043_944_368_900_976],
];
const lmsFromOklab: Matrix = [
  [1, 0.396_337_777_4, 0.215_803_757_3],
  [1, -0.105_561_345_8, -0.063_854_172_8],
  [1, -0.089_484_177_5, -1.291_485_548],
];
const linearSrgbFromLms: Matrix = [
  [4.076_741_662_1, -3.307_711_591_3, 0.230_969_929_2],
  [-1.268_438_004_6, 2.609_757_401_1, -0.341_319_396_5],
  [-0.004_196_086_3, -0.703_418_614_7, 1.707_614_701],
];
/** The D50 white, which lab() and lch() are relative to. */
const whiteD50 = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];

/** sRGB's transfer function, gamma-encoded from linear light, its sign kept. */
function gammaEncoded(channel: number): number {
  const magnitude = Math.abs(channel);
  const encoded =
    magnitude <= 0.003_130_8 ? magnitude * 12.92 : 1.055 * magnitude ** (1 / 2.4) - 0.055;
  return Math.sign(channel) * encoded;
}

/** sRGB's transfer function, linear light from gamma-encoded, its sign kept. */
function linearLight(channel: number): number {
  const magnitude = Math.abs(channel);
  const linear = magnitude <= 0.040_45 ? magnitude / 12.92 : ((magnitude + 0.055) / 1.055) ** 2.4;
  return Math.sign(channel) * linear;
}

/** A number of a colour function, `none` as 0, a percentage as that share of `whole`. */
function numberOf(text: string, whole: number): number {
  if (text === 'none') return 0;
  const value = Number.parseFloat(text);
  return text.endsWith('%') ? (value / 100) * whole : value;
}

/** A hue in degrees. */
function hueOf(text: string): number {
  const value = Number.parseFloat(text);
  const unit = /[a-z]*$/u.exec(text)?.[0] ?? '';
  const degreesPer: Readonly<Record<string, number>> = {
    '': 1,
    deg: 1,
    grad: 0.9,
    rad: 180 / Math.PI,
    turn: 360,
  };
  if (text === 'none') return 0;
  return value * (degreesPer[unit] ?? Number.NaN);
}

/** Linear sRGB of a lab() colour, relative to D50. */
function linearFromLab(lightness: number, a: number, b: number): readonly number[] {
  const kappa = 24_389 / 27;
  const epsilon = 216 / 24_389;
  const fy = (lightness + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inverse = (f: number): number => (f ** 3 > epsilon ? f ** 3 : (116 * f - 16) / kappa);
  const relative = [
    inverse(fx),
    lightness > kappa * epsilon ? fy ** 3 : lightness / kappa,
    inverse(fz),
  ];
  const xyzD50 = relative.map((channel, index) => channel * (whiteD50[index] ?? 0));
  return multiplied(linearSrgbFromXyzD65, multiplied(xyzD65FromXyzD50, xyzD50));
}

/** Linear sRGB of an oklab() colour. */
function linearFromOklab(lightness: number, a: number, b: number): readonly number[] {
  const lms = multiplied(lmsFromOklab, [lightness, a, b]).map((channel) => channel ** 3);
  return multiplied(linearSrgbFromLms, lms);
}

/** Gamma-encoded sRGB of an hsl() colour, saturation and lightness from 0 to 1. */
function srgbFromHsl(hue: number, saturation: number, lightness: number): readonly number[] {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  return [0, 8, 4].map((offset) => {
    const k = (offset + hue / 30) % 12;
    return lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
}

/** Gamma-encoded sRGB of an hwb() colour, whiteness and blackness from 0 to 1. */
function srgbFromHwb(hue: number, whiteness: number, blackness: number): readonly number[] {
  if (whiteness + blackness >= 1) {
    const grey = whiteness / (whiteness + blackness);
    return [grey, grey, grey];
  }
  return srgbFromHsl(hue, 1, 0.5).map(
    (channel) => channel * (1 - whiteness - blackness) + whiteness,
  );
}

/** Gamma-encoded sRGB of color(space …), for the spaces a theme is likely to write. */
function srgbFromColorFunction(space: string, values: readonly number[]): readonly number[] {
  const xyzD65 = (xyz: readonly number[]): readonly number[] =>
    multiplied(linearSrgbFromXyzD65, xyz).map(gammaEncoded);
  if (space === 'srgb') return values;
  if (space === 'srgb-linear') return values.map(gammaEncoded);
  if (space === 'display-p3')
    return xyzD65(multiplied(xyzD65FromLinearP3, values.map(linearLight)));
  if (space === 'xyz' || space === 'xyz-d65') return xyzD65(values);
  if (space === 'xyz-d50') return xyzD65(multiplied(xyzD65FromXyzD50, values));
  throw new Error(`color(${space} …) is a space tokens.test.ts does not read`);
}

/** Gamma-encoded sRGB of a colour function's channels, `parts` as written. */
function srgbFromFunction(name: string, parts: readonly string[]): readonly number[] {
  const [first = '', second = '', third = ''] = parts;
  const polar = (chroma: number, hue: number): readonly number[] => [
    chroma * Math.cos((hue * Math.PI) / 180),
    chroma * Math.sin((hue * Math.PI) / 180),
  ];
  if (name === 'rgb' || name === 'rgba')
    return parts.slice(0, 3).map((part) => numberOf(part, 255) / 255);
  if (name === 'hsl' || name === 'hsla') {
    return srgbFromHsl(hueOf(first), numberOf(second, 100) / 100, numberOf(third, 100) / 100);
  }
  if (name === 'hwb')
    return srgbFromHwb(hueOf(first), numberOf(second, 100) / 100, numberOf(third, 100) / 100);
  if (name === 'lab') {
    return linearFromLab(numberOf(first, 100), numberOf(second, 125), numberOf(third, 125)).map(
      gammaEncoded,
    );
  }
  if (name === 'lch') {
    const [a = 0, b = 0] = polar(numberOf(second, 150), hueOf(third));
    return linearFromLab(numberOf(first, 100), a, b).map(gammaEncoded);
  }
  if (name === 'oklab') {
    return linearFromOklab(numberOf(first, 1), numberOf(second, 0.4), numberOf(third, 0.4)).map(
      gammaEncoded,
    );
  }
  if (name === 'oklch') {
    const [a = 0, b = 0] = polar(numberOf(second, 0.4), hueOf(third));
    return linearFromOklab(numberOf(first, 1), a, b).map(gammaEncoded);
  }
  return srgbFromColorFunction(
    first,
    parts.slice(1, 4).map((part) => numberOf(part, 1)),
  );
}

/** `rgb` and `alpha`, clipped to sRGB's gamut; undefined when a channel is no number. */
function clipped(rgb: readonly number[], alpha: number): Channels | undefined {
  if (rgb.length !== 3 || ![...rgb, alpha].every(Number.isFinite)) return undefined;
  const unit = (channel: number): number => Math.min(1, Math.max(0, channel));
  return { rgb: rgb.map(unit), alpha: unit(alpha) };
}

/**
 * A plain colour value, a hex colour, `transparent` or one colour function, as sRGB channels, read
 * here apart from readPuniTokens, which computes no colour space; undefined for any other text.
 */
function parsedColour(colour: string): Channels | undefined {
  const text = colour.trim().toLowerCase();
  if (text === 'transparent') return { rgb: [0, 0, 0], alpha: 0 };
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/u.exec(text)?.[1];
  if (hex !== undefined) {
    const digits =
      hex.length <= 4
        ? (hex.match(/./gu) ?? []).map((digit) => digit + digit)
        : (hex.match(/../gu) ?? []);
    const [red, green, blue, alpha = 255] = digits.map((pair) => Number.parseInt(pair, 16));
    return clipped(
      [red, green, blue].map((channel = 0) => channel / 255),
      alpha / 255,
    );
  }
  const call = /^([a-z-]+)\(([^()]*)\)$/u.exec(text);
  if (call === null) return undefined;
  const [, name = '', body = ''] = call;
  const [main = '', slashAlpha] = body.split('/');
  const parts = main.split(/[\s,]+/u).filter((part) => part !== '');
  const channelCount = name === 'color' ? 4 : 3;
  const alphaText = slashAlpha?.trim() ?? parts[channelCount] ?? '1';
  return clipped(srgbFromFunction(name, parts), numberOf(alphaText, 1));
}

/** A plain colour as sRGB channels, which the case fails on when it reads none. */
function channels(colour: string): Channels {
  const read = parsedColour(colour);
  if (read === undefined) throw new Error(`${colour} is no plain colour tokens.test.ts reads`);
  return read;
}

/** `colour` laid over the opaque `under`, as sRGB channels. */
function composited(colour: string, under: readonly number[]): readonly number[] {
  const { rgb, alpha } = channels(colour);
  return rgb.map((channel, index) => channel * alpha + (under[index] ?? 0) * (1 - alpha));
}

/** WCAG's relative luminance of opaque sRGB channels. */
function relativeLuminance(rgb: readonly number[]): number {
  const [red = 0, green = 0, blue = 0] = rgb.map(linearLight);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** WCAG's contrast ratio of two opaque sRGB colours. */
function contrastRatio(first: readonly number[], second: readonly number[]): number {
  const [lighter = 0, darker = 0] = [relativeLuminance(first), relativeLuminance(second)].toSorted(
    (a, b) => b - a,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

/** Each role whose value is no colour, or one with no dark value of its own. */
function rolesWithoutDarkValue(tokens: ReadonlyMap<string, kit.PuniToken>): readonly string[] {
  return roleNames.filter((role) => {
    const token = tokens.get(`--color-${role}`);
    return token?.kind !== 'colour' || !token.hasDarkValue;
  });
}

/**
 * Each role and palette in which the role's foreground falls below AA contrast on it, the role laid
 * over the page's background and the foreground over the role, as `role in palette`.
 */
function pairsBelowAa(tokens: ReadonlyMap<string, kit.PuniToken>): readonly string[] {
  return palettes.flatMap((palette) => {
    const page = composited(roleColour(tokens, 'background')[palette], [1, 1, 1]);
    return roles.flatMap(({ role, foreground }) => {
      if (foreground === undefined) return [];
      const surface = composited(roleColour(tokens, role)[palette], page);
      const text = composited(roleColour(tokens, foreground)[palette], surface);
      return contrastRatio(surface, text) >= aaContrast ? [] : [`${role} in ${palette}`];
    });
  });
}

/** Each palette in which accent and muted come to one colour, as `accent equals muted in palette`. */
function palettesWhereAccentIsMuted(tokens: ReadonlyMap<string, kit.PuniToken>): readonly string[] {
  return palettes.flatMap((palette) => {
    const [accent, muted] = ['accent', 'muted'].map((role) => {
      const { rgb, alpha } = channels(roleColour(tokens, role)[palette]);
      return [...rgb, alpha].map((channel) => Math.round(channel * 255)).join(' ');
    });
    return accent === muted ? [`accent equals muted in ${palette}`] : [];
  });
}

test('[p20] readPuniTokens returns every token with its value in each palette', () => {
  const texts = themeTexts();
  const tokens = kit.readPuniTokens(texts);
  const own = declaredNames(texts.theme);
  const defaults = declaredNames(texts.defaults).filter((name) => !name.startsWith('--color-'));
  const expected = [
    ...roleNames.map((role) => `--color-${role}`),
    ...['--radius', '--radius-sm', '--radius-md', '--radius-lg', '--radius-xl'],
    ...['--font-body', '--font-display', '--font-mono', '--spacing'],
    ...own,
    ...defaults,
  ];
  expect(expected.filter((name) => !tokens.has(name))).toEqual([]);
  // Tailwind's palettes are cleared, so a colour is a role or one theme.css declares.
  const colours = [...tokens].filter(([, token]) => token.kind === 'colour');
  expect(colours.map(([name]) => name).filter((name) => !own.includes(name))).toEqual([]);
  const notPlain = colours.flatMap(([name, token]) =>
    palettes.flatMap((palette) => {
      const value = token.kind === 'colour' ? token[palette] : '';
      const isPlain =
        !/var\(|light-dark\(|color-mix\(/iu.test(value) && parsedColour(value) !== undefined;
      return isPlain ? [] : [`${name} in ${palette}: ${value}`];
    }),
  );
  expect(notPlain).toEqual([]);
  expect(tokens.get('--spacing')?.kind).toBe('value');
});

test('[p20] a role without a dark value fails naming it', () => {
  const texts = themeTexts();
  const tokens = kit.readPuniTokens(texts);
  expect(rolesWithoutDarkValue(tokens)).toEqual([]);
  for (const role of roleNames) {
    const name = `--color-${role}`;
    const theme = themeWith(texts.theme, name, roleColour(tokens, role).light);
    expect(rolesWithoutDarkValue(kit.readPuniTokens({ ...texts, theme }))).toEqual([role]);
  }
});

test('[p20] every role and its foreground reach WCAG 2.2 AA in both palettes', () => {
  const texts = themeTexts();
  expect(pairsBelowAa(kit.readPuniTokens(texts))).toEqual([]);
  for (const { role, foreground } of roles) {
    if (foreground === undefined) continue;
    const theme = themeWith(texts.theme, `--color-${foreground}`, `var(--color-${role})`);
    expect(pairsBelowAa(kit.readPuniTokens({ ...texts, theme }))).toEqual(
      palettes.map((palette) => `${role} in ${palette}`),
    );
  }
});

test('[p20] accent differs from muted in both palettes', () => {
  const texts = themeTexts();
  expect(palettesWhereAccentIsMuted(kit.readPuniTokens(texts))).toEqual([]);
  const theme = themeWith(texts.theme, '--color-accent', 'var(--color-muted)');
  expect(palettesWhereAccentIsMuted(kit.readPuniTokens({ ...texts, theme }))).toEqual(
    palettes.map((palette) => `accent equals muted in ${palette}`),
  );
});

/** The message of the failure readPuniTokens throws over `theme`, in place of the kit's theme.css. */
function assertUnreadable(theme: string, message: string): void {
  throws(() => kit.readPuniTokens({ ...themeTexts(), theme }), {
    message: `readPuniTokens cannot read the theme declaration ${message}`,
  });
}

test('[p20] readPuniTokens fails naming a declaration it cannot read', () => {
  const { theme } = themeTexts();
  assertUnreadable(
    themeWith(theme, '--color-primary', 'var(--color-absent)'),
    '--color-primary: var(--color-absent): it names --color-absent, which no declaration holds',
  );
  assertUnreadable(
    themeWith(theme, '--color-primary', 'light-dark(var(--color-muted))'),
    '--color-primary: light-dark(var(--color-muted)): light-dark() takes a light and a dark value',
  );
  assertUnreadable(
    themeWith(theme, '--color-primary', 'var(--color-primary)'),
    '--color-primary: var(--color-primary): it names itself: --color-primary names --color-primary',
  );
  assertUnreadable(
    themeWith(theme, '--color-primary', 'var(--color-absent, 1px)'),
    '--color-primary: var(--color-absent, 1px): it comes to 1px in the light palette, which is no hex colour, transparent or colour function',
  );
  assertUnreadable(
    theme.replace('@theme {', '@theme {\n  color: red;'),
    'color: red: a theme block holds custom properties alone',
  );
});

test('[p20] readPuniTokens refuses a colour mixed with color-mix(), naming it', () => {
  const { theme } = themeTexts();
  const mix = 'color-mix(in oklab, var(--color-primary) 50%, var(--color-background))';
  assertUnreadable(
    themeWith(theme, '--color-ring', mix),
    `--color-ring: ${mix}: it mixes colours with color-mix(), which readPuniTokens does not compute; write the colour it comes to`,
  );
});

test('[p20] readPuniTokens refuses a named colour other than transparent, naming it', () => {
  const { theme } = themeTexts();
  const named = 'light-dark(#ffffff, rebeccapurple)';
  assertUnreadable(
    themeWith(theme, '--color-ring', named),
    `--color-ring: ${named}: it names the colour rebeccapurple in the dark palette, which Claude Design does not read; write the colour it comes to as a hex colour or a colour function`,
  );
  const transparent = 'light-dark(transparent, #000000)';
  const tokens = kit.readPuniTokens({
    ...themeTexts(),
    theme: themeWith(theme, '--color-ring', transparent),
  });
  expect(tokens.get('--color-ring')).toEqual({
    kind: 'colour',
    light: 'transparent',
    dark: '#000000',
    hasDarkValue: true,
  });
});

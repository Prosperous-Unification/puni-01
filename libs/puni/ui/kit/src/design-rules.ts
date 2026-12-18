/** One rule every design drawn with the kit keeps, and what breaking it costs. */
export interface PuniDesignRule {
  /** What to do, said as an instruction to whoever draws the screen. */
  readonly rule: string;
  /** What goes wrong without it. */
  readonly why: string;
}

/**
 * The rules a screen drawn with the kit keeps, by a person or an agent, whatever the theme's look:
 * the habits that make a generated screen read as generated. The Claude Design system's README
 * lists them, and design-rules.test.ts holds the kit's own files to those a test can check.
 */
export const puniDesignRules: readonly PuniDesignRule[] = [
  {
    rule: 'Cut text first: no eyebrow labels above headings, no section names, no line that restates what a chart, table or icon already shows.',
    why: 'Every extra line competes with the content, and a screen full of explaining text looks generated.',
  },
  {
    rule: 'Write no emoji, middle dots or arrow characters in interface text; an icon from the kit stands where a symbol would.',
    why: 'Typed symbols render unevenly across systems and are a common mark of generated UI.',
  },
  {
    rule: 'Use one typeface, the theme’s body face, and few text sizes; make hierarchy with a lighter neutral before a bigger or bolder size, and keep the largest heading for the page title.',
    why: 'Mixed faces and many sizes make a screen look assembled rather than designed.',
  },
  {
    rule: 'Take every padding, gap, size and radius from the theme’s scales; group what belongs together closer than what does not.',
    why: 'Values that are almost right add up to a screen that feels off, and wrong grouping hides which control acts on what.',
  },
  {
    rule: 'Give a rounded box inside another the inner radius, and the outer box that radius plus the padding between them.',
    why: 'Equal radii on nested boxes make the corners look uneven.',
  },
  {
    rule: 'Use only the theme’s colour roles: accents rarely and only where they mean something, neutrals in steps, one step lower to quieten an element and one step higher to raise it.',
    why: 'An accent only draws the eye while it is rare, and colours outside the palette break the theme.',
  },
  {
    rule: 'Draw no gradients, glows, pulsing dots or decorative separators.',
    why: 'They add noise without information and date a design at once.',
  },
  {
    rule: 'Use only the kit’s icons, from its one icon set, never one drawn beside them; keep an icon beside text no larger than the text, and an icon-only button large enough to hit.',
    why: 'Mixed icon styles look patched together, and a small icon-only button is missed.',
  },
  {
    rule: 'Fill screens with data as the backend gives it: long names, empty states, missing values, uneven numbers.',
    why: 'Best-case data hides the layouts that break on real accounts.',
  },
  {
    rule: 'Animate only what changes, such as an opening panel or a saved row, briefly; never reveal content on scroll.',
    why: 'A static screen feels abrupt where state changes, and motion elsewhere distracts.',
  },
  {
    rule: 'Name a token or variant by its role, such as button-hover, never by a mood, such as quiet or soft.',
    why: 'A role name says where a value is used; a mood name could mean anything.',
  },
];

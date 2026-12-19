/**
 * The checks that hold a design rule: the kit's own tests, ESLint's `puni/design-rules` on the UI
 * projects' code, and `puni dash ui design-check` on a canvas's artboards. Each enforcer has a test
 * that the rules it decides are exactly those that name it.
 */
export type PuniDesignCheck = 'kit-tests' | 'eslint' | 'canvas-check';

/** How each check is named to the reader of the Design System's README. */
export const puniDesignChecks: Readonly<Record<PuniDesignCheck, string>> = {
  'kit-tests': 'the kit’s own tests',
  eslint: 'ESLint’s `puni/design-rules` on the code of puni-01’s UI projects',
  'canvas-check': '`puni dash ui design-check` on a canvas’s artboards',
};

/**
 * A rule some check decides: the checks, what a finding tells its author to use instead, and the
 * part of the rule no check decides, which is judged in review.
 */
interface PuniDesignChecked {
  readonly checks: readonly [PuniDesignCheck, ...PuniDesignCheck[]];
  readonly fix: string;
  readonly rest?: string;
}

/** A rule no check can decide, and why. */
interface PuniDesignJudged {
  readonly judged: string;
}

/** One rule every design drawn with the kit keeps, and what breaking it costs. */
export interface PuniDesignRule {
  /** Stable, in kebab case: findings and the checks' tables name the rule by it. */
  readonly id: string;
  /** What to do, said as an instruction to whoever draws the screen. */
  readonly rule: string;
  /** What goes wrong without it. */
  readonly why: string;
  readonly enforcement: PuniDesignChecked | PuniDesignJudged;
}

const ruleTable = {
  'cut-text': {
    rule: 'Cut text first: no eyebrow labels above headings, no section names, no line that restates what a chart, table or icon already shows.',
    why: 'Every extra line competes with the content, and a screen full of explaining text looks generated.',
    enforcement: {
      judged: 'Whether a line restates what the screen already shows depends on what it means.',
    },
  },
  'no-typed-symbols': {
    rule: 'Write no emoji, middle dots or arrow characters in interface text; an icon from the kit stands where a symbol would.',
    why: 'Typed symbols render unevenly across systems and are a common mark of generated UI.',
    enforcement: {
      checks: ['kit-tests', 'eslint', 'canvas-check'],
      fix: 'write plain words, or mount an icon of the kit',
    },
  },
  'one-typeface': {
    rule: 'Use one typeface, the theme’s body face, and few text sizes; make hierarchy with a lighter neutral before a bigger or bolder size, and keep the largest heading for the page title.',
    why: 'Mixed faces and many sizes make a screen look assembled rather than designed.',
    enforcement: {
      checks: ['kit-tests', 'eslint', 'canvas-check'],
      fix: 'use the theme’s faces only: the body face by default, var(--font-*) in CSS, font-mono for code',
      rest: 'how many sizes a screen uses and how its hierarchy reads',
    },
  },
  'theme-scales': {
    rule: 'Take every padding, gap, size and radius from the theme’s scales; group what belongs together closer than what does not.',
    why: 'Values that are almost right add up to a screen that feels off, and wrong grouping hides which control acts on what.',
    enforcement: {
      checks: ['eslint', 'canvas-check'],
      fix: 'take a step of the theme’s scales: a utility such as p-4, rounded-md or text-sm, or calc(var(--spacing) * n), var(--radius-*) and var(--text-*) in CSS',
      rest: 'whether related things are grouped closer than unrelated ones',
    },
  },
  'nested-radii': {
    rule: 'Give a rounded box inside another the inner radius, and the outer box that radius plus the padding between them.',
    why: 'Equal radii on nested boxes make the corners look uneven.',
    enforcement: {
      judged:
        'Which box sits inside which, and the padding between them, is known only once the layout renders.',
    },
  },
  'theme-colours': {
    rule: 'Use only the theme’s colour roles: accents rarely and only where they mean something, neutrals in steps, one step lower to quieten an element and one step higher to raise it.',
    why: 'An accent only draws the eye while it is rare, and colours outside the palette break the theme.',
    enforcement: {
      checks: ['kit-tests', 'eslint', 'canvas-check'],
      fix: 'use a colour role of the theme: a utility such as bg-primary or text-muted-foreground, or var(--color-*) in CSS',
      rest: 'how rarely accents appear and whether neutrals step as they should',
    },
  },
  'no-decoration': {
    rule: 'Draw no gradients, glows, pulsing dots or decorative separators.',
    why: 'They add noise without information and date a design at once.',
    enforcement: {
      checks: ['kit-tests', 'eslint', 'canvas-check'],
      fix: 'fill with one colour role and keep edges plain: no gradient, blur, text or drop shadow, or pulse',
      rest: 'whether a separator carries meaning or only decorates',
    },
  },
  'kit-icons': {
    rule: 'Use only the kit’s icons, from its one icon set, never one drawn beside them; keep an icon beside text no larger than the text, and an icon-only button large enough to hit.',
    why: 'Mixed icon styles look patched together, and a small icon-only button is missed.',
    enforcement: {
      checks: ['eslint', 'canvas-check'],
      fix: 'mount an icon the kit exports, such as PuniPlusIcon, never an inline <svg>',
      rest: 'icon sizes beside text and the size of icon-only buttons',
    },
  },
  'real-data': {
    rule: 'Fill screens with data as the backend gives it: long names, empty states, missing values, uneven numbers.',
    why: 'Best-case data hides the layouts that break on real accounts.',
    enforcement: {
      judged:
        'Whether sample data is realistic depends on what the backend returns, which no check of the markup knows.',
    },
  },
  'motion-on-change': {
    rule: 'Animate only what changes, such as an opening panel or a saved row, briefly; never reveal content on scroll.',
    why: 'A static screen feels abrupt where state changes, and motion elsewhere distracts.',
    enforcement: {
      checks: ['canvas-check'],
      fix: 'show content as it stands; animate only a change of state, such as a panel that opens',
      rest: 'which animations follow a change of state, and how long they run',
    },
  },
  'role-names': {
    rule: 'Name a token or variant by its role, such as button-hover, never by a mood, such as quiet or soft.',
    why: 'A role name says where a value is used; a mood name could mean anything.',
    enforcement: {
      checks: ['kit-tests', 'canvas-check'],
      fix: 'name the custom property by where it is used, such as --color-button-hover',
      rest: 'the names of variants in code',
    },
  },
} satisfies Readonly<Record<string, Omit<PuniDesignRule, 'id'>>>;

type PuniDesignRuleId = keyof typeof ruleTable;

/** The ids of the rules some check decides, which each check's findings name. */
export type PuniDesignCheckedId = {
  [Id in PuniDesignRuleId]: (typeof ruleTable)[Id]['enforcement'] extends PuniDesignChecked
    ? Id
    : never;
}[PuniDesignRuleId];

/**
 * The rules a screen drawn with the kit keeps, by a person or an agent, whatever the theme's look:
 * the habits that make a generated screen read as generated. The Claude Design system's README
 * lists them with how each is checked; design-patterns.ts holds what the checks match.
 */
export const puniDesignRules: readonly PuniDesignRule[] = Object.entries(ruleTable).map(
  ([id, rule]) => ({ id, ...rule }),
);

/** What a finding of the rule `id` tells its author to use instead. */
export function readDesignFix(id: PuniDesignCheckedId): string {
  return ruleTable[id].enforcement.fix;
}

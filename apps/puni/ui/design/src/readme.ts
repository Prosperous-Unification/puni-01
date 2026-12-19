import { type PuniDesignRule, puniDesignChecks, puniDesignRules } from '@puni-monorepo/ui-kit';
import { cardPath, componentReadmePath, propsFile } from './component-cards';
import type { PuniLeftOutToken } from './tokens-file';

/**
 * project/README.md, which every reader of the system and every canvas install starts from: what
 * the kit is, the design rules every screen drawn with it keeps and how each is checked, then
 * "Consuming this system" with the global, every file to copy, the folder an install makes, the head lines in order and why the React 19 file stands before support.js, the
 * files of a trial canvas under project/canvas/, where each component's README and the props of
 * every component are, how the palette is chosen, and the tokens tokens.json leaves out with their
 * reasons. With editing "code", Claude Design generates no api/ cards, where its Design type would
 * send an agent for a component's props, so this README points to the files that hold them.
 */
/** How `enforcement` holds a rule, said after the rule in the README. */
function describeEnforcement(enforcement: PuniDesignRule['enforcement']): string {
  if ('judged' in enforcement) return `Judged in review: ${enforcement.judged}`;
  const checks = enforcement.checks.map((check) => puniDesignChecks[check]);
  const listed =
    checks.length === 1
      ? checks.join('')
      : `${checks.slice(0, -1).join(', ')} and ${checks.at(-1) ?? ''}`;
  const rest = enforcement.rest === undefined ? '' : `; judged in review: ${enforcement.rest}`;
  return `Checked by ${listed}${rest}.`;
}

export function systemReadme({
  title,
  namespace,
  folder,
  lines,
  files,
  canvasFiles,
  components,
  leftOut,
}: {
  readonly title: string;
  readonly namespace: string;
  /** The folder under ds/ an install makes from the namespace. */
  readonly folder: string;
  /** The head lines in load order. */
  readonly lines: readonly string[];
  /** Every file an install copies, by its path under project/. */
  readonly files: readonly string[];
  /** The head lines and the probe artboard of a trial canvas, by their paths under project/. */
  readonly canvasFiles: { readonly head: string; readonly probe: string };
  readonly components: readonly string[];
  readonly leftOut: readonly PuniLeftOutToken[];
}): string {
  const [first = 'PuniButton'] = components;
  return [
    `# ${title}`,
    '',
    `${title} is the design system of puni-01: the React components of its kit, \`libs/puni/ui/kit\`, built on shadcn and Radix with Tailwind CSS and running on React 19.`,
    `Its components are ${components.map((name) => `\`${name}\``).join(', ')}.`,
    'Its look, the colours, corners and faces of the theme and the classes of each component, is a stand-in: neutral until the owner has approved one, when a later build of puni-01 replaces it here.',
    'This system is synced from code: change it in puni-01 and build it again with `puni dash ui design-system`, never on this page.',
    '',
    '## Design rules',
    '',
    'Every screen drawn with this system keeps these rules, whatever its look; after each, how it is checked:',
    '',
    ...puniDesignRules.map(
      ({ rule, why, enforcement }) => `- ${rule} ${why} ${describeEnforcement(enforcement)}`,
    ),
    '',
    "A canvas's artboards are checked once read back into files: `puni dash ui design-check` takes the .dc.html, .html and .css files, or the directory holding them, and prints `path:line: rule-id: what breaks it; what to use instead` for each finding, exiting non-zero when there is one.",
    'Draw every artboard so that it finds nothing: text without typed symbols, icons mounted from the kit, colours, faces and lengths from the theme as `var(--color-*)`, `var(--font-*)`, `calc(var(--spacing) * n)`, `var(--radius-*)` and `var(--text-*)`, and no gradient, glow, pulse or scroll reveal. What it cannot decide is judged in review.',
    '',
    '## Consuming this system',
    '',
    `The kit is the global \`window.${namespace}\`: each component is \`${namespace}.<Name>\`, such as \`${namespace}.${first}\`, beside \`${namespace}.examples\` and \`${namespace}.commit\`, the commit of puni-01 it was built from.`,
    '',
    '### The files to copy',
    '',
    `A canvas installs the system in \`ds/${folder}/\`, the folder its namespace \`${namespace}\` gives in lower case, with every file below at the path it has here:`,
    '',
    ...files.map((file) => `- \`${file}\``),
    '',
    'No head line loads `tokens.json`, and it is copied all the same: the canvas reads its colour and text-style menus from it.',
    '',
    '### The head lines of an artboard',
    '',
    'In the head of every artboard, in this order, the line that loads `support.js` kept exactly as the canvas gives it:',
    '',
    '```html',
    ...lines,
    '```',
    '',
    `The React 19 file, \`ds/${folder}/components/lib/react19.js\`, is required, and it is the one line before \`support.js\`.`,
    "The canvas runtime `support.js` brings React 18, and the Design type tells agents to leave a system's React files behind and to load every script after `support.js`, even where a README lists them.",
    `Not this system: its components are written for React 19, and \`react19.js\` must run before \`support.js\` to keep the runtime's React 18 from taking the page while the runtime still starts on it.`,
    `Without it, or after \`support.js\`, the page's React is 18 and \`components/bundle.js\` refuses to run: it throws an error naming \`react19.js\` and its place, and \`window.${namespace}\` is never set.`,
    '',
    `This system holds these lines as \`${canvasFiles.head}\`, and the probe artboard of a trial canvas as \`${canvasFiles.probe}\`: copied to the root of a canvas, it prints React's version and \`${namespace}.commit\` and mounts each component in a pane of \`data-theme="light"\` and one of \`data-theme="dark"\`, each painting its own background. An install need not copy either to \`ds/${folder}/\`.`,
    '',
    `Mount the real components with x-import, such as \`<x-import component-from-global-scope="${namespace}.${first}">Save</x-import>\`, and never draw a look-alike.`,
    '',
    '### Each component',
    '',
    `Each component has a README that says what it is and how to mount it, and a card that shows its examples. The props of every component are its \`<Name>Props\` declaration in \`${propsFile}\`, as the kit writes it:`,
    '',
    ...components.map(
      (name) =>
        `- \`${name}\`: \`${componentReadmePath(name)}\`, its card \`${cardPath(name)}\` and \`${name}Props\` in \`${propsFile}\`.`,
    ),
    '',
    '### Light and dark',
    '',
    'With no `data-theme`, the kit, and canvas CSS that uses its role names such as `var(--color-background)`, follow the light or dark preference of the system it is read on.',
    "That holds because `components/bundle.css`, loaded after `tokens.css`, repeats the kit's role colours outside a cascade layer, each as `light-dark()` of its light and its dark value.",
    '`data-theme="light"` or `data-theme="dark"` on the root of an artboard, or on any element, fixes the palette for what is in it.',
    'So `tokens.css` has to load before `components/bundle.css`: the other way round its light values win, and the kit stays light on a dark system.',
    '',
    '### Tokens that tokens.json leaves out',
    '',
    '`tokens.css` declares every token of the theme. These have no family in `tokens.json`, or a value in a form Claude Design cannot read there, such as a length in vw or ch, so they are only in `tokens.css`:',
    '',
    ...leftOut.map(({ token, reason }) => `- \`${token}\`: ${reason}.`),
    '',
  ].join('\n');
}

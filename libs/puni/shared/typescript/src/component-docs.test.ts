import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import {
  closeAfterEach,
  createMemoryHost,
  type PuniMemoryTree,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import * as plugin from './index';

const track = closeAfterEach();

function openComponentDocs(tree: PuniMemoryTree): plugin.PuniComponentDocsExports['componentDocs'] {
  return track(
    DiBag.createBuilder()
      .withInstalledModules([plugin.componentDocsModule])
      .withServices({ fileSystem: createMemoryHost(tree).services.fileSystem })
      .buildContainer(),
  ).resolve('componentDocs');
}

const modulePath = '/kit/button.tsx';
const examplesPath = '/kit/button.examples.tsx';

const buttonProps = [
  'export interface PuniButtonProps {',
  '  /** What the button says. */',
  '  readonly label: string;',
  '}',
].join('\n');

const button = [
  "import { cva } from 'class-variance-authority';",
  '',
  "export const puniButtonVariants = cva('rounded');",
  '',
  '/** What a button is given. */',
  buttonProps,
  '',
  '/**',
  ' * Starts an action.',
  ' *',
  ' * @example',
  ' * <PuniButton label="Sign in" />',
  ' */',
  'export function PuniButton({ label }: PuniButtonProps) {',
  '  return <button>{label}</button>;',
  '}',
  '',
].join('\n');

const buttonExamples = [
  "import { PuniButton } from './button';",
  '',
  'export type Shown = string;',
  "const label = 'Sign in';",
  'export const primary = <PuniButton label={label} />;',
  'export const disabled = <PuniButton label="Wait" />;',
  'export default primary;',
  '',
].join('\n');

/** The names of the components `text` exports. */
function componentNames(text: string): string[] {
  return openComponentDocs({ [modulePath]: text, [examplesPath]: buttonExamples })
    .componentsOf(modulePath)
    .map(({ name }) => name);
}

/** The names of the examples `text` exports, read as the examples file of the button. */
function exampleNames(text: string): readonly string[] | undefined {
  return openComponentDocs({ [modulePath]: button, [examplesPath]: text })
    .componentsOf(modulePath)
    .at(0)?.exampleNames;
}

/** `declaration` beside a component, so that leaving it out is seen to leave the component in. */
const besideButton = (declaration: string): string => `${button}\n${declaration}\n`;

test('[p20] componentDocs returns each exported component with its JSDoc and examples', () => {
  const docs = openComponentDocs({
    [modulePath]: [
      button,
      'export type PuniLinkProps = { readonly to: string };',
      '/** Goes to a page. */',
      'export const PuniLink = ({ to }: PuniLinkProps) => <a href={to} />;',
    ].join('\n'),
    [examplesPath]: buttonExamples,
  });
  expect(docs.componentsOf(modulePath)).toEqual([
    {
      name: 'PuniButton',
      docText: 'Starts an action.\n\n@example\n<PuniButton label="Sign in" />',
      props: buttonProps,
      propsTypeNames: [],
      propsLocalTypeNames: [],
      examplesPath,
      exampleNames: ['primary', 'disabled'],
    },
    {
      name: 'PuniLink',
      docText: 'Goes to a page.',
      props: 'export type PuniLinkProps = { readonly to: string };',
      propsTypeNames: [],
      propsLocalTypeNames: [],
      examplesPath,
      exampleNames: ['primary', 'disabled'],
    },
  ]);
});

test("[p20] componentDocs returns the text of each component's Props declaration", () => {
  const cardProps = [
    'export type PuniCardProps = Shared & {',
    '  /** The heading,',
    '   *  in a few words. */',
    "  readonly title: string; // kept; as it's written",
    '};',
  ].join('\n');
  const docs = openComponentDocs({
    [modulePath]: [
      button,
      '/** What a card is given. */',
      cardProps,
      '/** Groups content. */',
      'export function PuniCard({ title }: PuniCardProps) { return <div>{title}</div>; }',
    ].join('\n'),
    [examplesPath]: buttonExamples,
  });
  expect(docs.componentsOf(modulePath).map(({ name, props }) => [name, props])).toEqual([
    ['PuniButton', buttonProps],
    ['PuniCard', cardProps],
  ]);
});

test('[p20] componentDocs fails naming a component without a Props declaration', () => {
  const component = '/** Groups content. */\nexport function PuniCard() { return <div />; }';
  for (const declaration of [
    '',
    'interface PuniCardProps {}',
    'export interface PuniPanelProps {}',
    'export const PuniCardProps = {};',
    'interface PuniCardProps {}\nexport type { PuniCardProps };',
    'interface PuniCardProps {}\nexport { type PuniCardProps };',
    'interface PuniCardProps {}\nexport { PuniCardProps };',
    "export type { PuniCardProps } from './card-props';",
  ]) {
    const docs = openComponentDocs({
      [modulePath]: `${declaration}\n${component}\n`,
      [examplesPath]: buttonExamples,
    });
    throws(() => docs.componentsOf(modulePath), {
      message:
        'the component PuniCard has no props: /kit/button.tsx declares no interface or type PuniCardProps with export before it',
    });
  }
});

test('[p20] componentDocs fails naming a component without an examples file', () => {
  const docs = openComponentDocs({ [modulePath]: button });
  throws(() => docs.componentsOf(modulePath), {
    message: 'the component PuniButton has no examples: /kit/button.examples.tsx does not exist',
  });
});

test('[p20] componentDocs fails naming an examples file that exports no example', () => {
  const docs = openComponentDocs({
    [modulePath]: button,
    [examplesPath]: 'export type Shown = string;\nexport default 1;\n',
  });
  throws(() => docs.componentsOf(modulePath), {
    message:
      'the component PuniButton has no examples: /kit/button.examples.tsx exports no example',
  });
});

test('[p20] componentDocs fails naming a component without JSDoc', () => {
  for (const comment of ['', '// Not JSDoc.\n', '/* Nor this. */\n', '/** */\n']) {
    const docs = openComponentDocs({
      [modulePath]: `export interface PuniCardProps {}\n${comment}export function PuniCard() { return <div />; }\n`,
      [examplesPath]: buttonExamples,
    });
    throws(() => docs.componentsOf(modulePath), {
      message:
        'the component PuniCard of /kit/button.tsx has no JSDoc; write its usage on the component',
    });
  }
});

test('[p20] componentDocs takes functions, classes and memo, forwardRef and lazy constants as components', () => {
  const forms = [
    ['PuniFunction', 'export function PuniFunction() { return <i />; }'],
    ['PuniClass', 'export class PuniClass extends Component {}'],
    ['PuniArrow', 'export const PuniArrow = () => <i />;'],
    ['PuniExpression', 'export const PuniExpression = function () { return <i />; };'],
    ['PuniMemo', 'export const PuniMemo = memo(Inner);'],
    ['PuniReactMemo', 'export const PuniReactMemo = React.memo(Inner);'],
    ['PuniRef', 'export const PuniRef = forwardRef<A, B>((props, ref) => <i ref={ref} />);'],
    ['PuniReactRef', 'export const PuniReactRef = React.forwardRef(Inner);'],
    ['PuniLazy', "export const PuniLazy = lazy(() => import('./inner'));"],
    ['PuniReactLazy', "export const PuniReactLazy = React.lazy(() => import('./inner'));"],
    ['PuniAsserted', 'export const PuniAsserted = (memo(Inner) as Generic) satisfies Shown;'],
    ['PuniRenamed', 'function Inner() { return <i />; }\nexport { Inner as PuniRenamed };'],
  ] as const;
  const text = forms
    .map(([name, form]) => `export interface ${name}Props {}\n/** Shown. */\n${form}`)
    .join('\n');
  expect(componentNames(text)).toEqual(forms.map(([name]) => name));
});

test('[p20] componentDocs leaves out a constant holding null or undefined', () => {
  for (const value of ['null', 'undefined', 'null as Shown | null']) {
    expect(componentNames(besideButton(`export const PuniNothing = ${value};`))).toEqual([
      'PuniButton',
    ]);
  }
});

test('[p20] componentDocs leaves out a constant holding a plain call', () => {
  expect(componentNames(besideButton('export const PuniLimit = Number(3);'))).toEqual([
    'PuniButton',
  ]);
});

test('[p20] componentDocs leaves out a constant holding cva variants', () => {
  expect(
    componentNames(besideButton("export const PuniVariants = cva('rounded', { variants: {} });")),
  ).toEqual(['PuniButton']);
});

test('[p20] componentDocs leaves out a React context', () => {
  for (const call of ['createContext', 'React.createContext']) {
    expect(componentNames(besideButton(`export const PuniTheme = ${call}(null);`))).toEqual([
      'PuniButton',
    ]);
  }
});

test('[p20] componentDocs leaves out names exported by export type', () => {
  const card = 'function PuniCard() { return <div />; }\nexport type { PuniCard };';
  expect(componentNames(besideButton(card))).toEqual(['PuniButton']);
  expect(exampleNames(`${buttonExamples}const hidden = 1;\nexport type { hidden };\n`)).toEqual([
    'primary',
    'disabled',
  ]);
});

test('[p20] componentDocs leaves out names exported with an inline type modifier', () => {
  const card = 'function PuniCard() { return <div />; }\nexport { type PuniCard };';
  expect(componentNames(besideButton(card))).toEqual(['PuniButton']);
  expect(exampleNames(`${buttonExamples}const hidden = 1;\nexport { type hidden };\n`)).toEqual([
    'primary',
    'disabled',
  ]);
});

test('[p20] componentDocs reads an overloaded component as one, documented by its first signature', () => {
  const docs = openComponentDocs({
    [modulePath]: [
      'export interface PuniFieldProps {}',
      '/** Shows a field. */',
      'export function PuniField(props: A): Element;',
      'export function PuniField(props: B): Element;',
      'export function PuniField(props: A | B) { return <i />; }',
    ].join('\n'),
    [examplesPath]: buttonExamples,
  });
  expect(docs.componentsOf(modulePath).map(({ name, docText }) => [name, docText])).toEqual([
    ['PuniField', 'Shows a field.'],
  ]);
});

test('[p20] componentDocs counts an example passed on from another module, unless only its type is', () => {
  expect(
    exampleNames(
      [
        "import { primary, type Kind } from './shared';",
        "import type { Shown } from './shared';",
        'export { primary, Kind, Shown };',
        "export { large as big, type Size } from './sizes';",
        "export type { Colour } from './colours';",
        "export * as grouped from './grouped';",
        "export { default } from './shared';",
      ].join('\n'),
    ),
  ).toEqual(['primary', 'big', 'grouped']);
});

test('[p20] componentDocs asks nothing of a module without components', () => {
  const docs = openComponentDocs({
    [modulePath]: [
      "export { PuniOther } from './other';",
      'export const Sizes = { small: 1 } as const;',
      'export const PuniRoot = Primitive.Root;',
      'export const { PuniPart } = () => <i />;',
      'export let PuniLater = () => <i />;',
      'export type PuniKind = string;',
      'export function usePuni() {}',
      'function Hidden() { return <i />; }',
      'export default Hidden;',
    ].join('\n'),
  });
  expect(docs.componentsOf(modulePath)).toEqual([]);
});

test('[p20] componentDocs names the types a Props declaration refers to, not its members', () => {
  const props = [
    'export interface PuniButtonProps<T> extends Base.Shared<T> {',
    '  readonly label: string;',
    '  readonly icon: React.ReactNode;',
    '  readonly size: typeof sizes[number];',
    '  readonly role?: `${AriaRole}-item`;',
    "  readonly tone?: 'Tone';",
    '  readonly value: T;',
    '}',
  ].join('\n');
  const [doc] = openComponentDocs({
    [modulePath]: button.replace(buttonProps, props),
    [examplesPath]: buttonExamples,
  }).componentsOf(modulePath);
  expect(doc?.propsTypeNames).toEqual(['Base', 'React', 'sizes', 'AriaRole']);
});

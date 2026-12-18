import { join, relative } from 'node:path';
import { createNodeFileSystem } from '@puni-monorepo/shared-adapters';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import { componentDocsModule } from '@puni-monorepo/shared-typescript';
import { DiBag } from 'di-bag';
import { PuniUiDesignComponentUnexported, PuniUiDesignExamplesUnlisted } from './failures';
import { readTypeImports } from './type-imports';

/**
 * A component of the kit as the tree shows it, read from its source by componentDocs of
 * libs/puni/shared/typescript, so that the tree says of it what its file says and nothing else.
 */
export interface PuniCardComponent {
  /** Its export's name, such as PuniButton, the folder of its card and README under components/. */
  readonly name: string;
  /** Its examples file by its path under the kit's src, the key of PuniUi.examples its card mounts. */
  readonly examples: string;
  /** Its JSDoc, tags included, whose first sentence Claude Design shows as its summary. */
  readonly docText: string;
  /** Its `<name>Props` declaration word for word, from `export` on. */
  readonly props: string;
  /** The type imports its Props declaration needs to stand alone, one statement each. */
  readonly typeImports: readonly string[];
}

/** Where components/index.d.ts stands under project/, the file Claude Design reads props from. */
export const propsFile = 'components/index.d.ts';

/** Where the card of `name` stands under project/. */
export function cardPath(name: string): string {
  return `components/${name}/preview.html`;
}

/** Where the README of `name` stands under project/. */
export function componentReadmePath(name: string): string {
  return `components/${name}/README.md`;
}

/** The `.tsx` files under `directory` that may hold a component: no test and no examples file. */
function listComponentModules(fileSystem: PuniFileSystem, directory: string): readonly string[] {
  return fileSystem
    .list(directory)
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .flatMap(({ name, kind }) => {
      const path = join(directory, name);
      if (kind === 'directory') return listComponentModules(fileSystem, path);
      return kind === 'file' && name.endsWith('.tsx') && !/\.(?:test|examples)\.tsx$/u.test(name)
        ? [path]
        : [];
    });
}

/**
 * Every component of the kit, in the order of the kit's exports, `kitExports` being the kit's
 * module namespace, whose keys a module namespace gives in code-unit order: each component
 * componentDocs finds in a `.tsx` file under `kitSource`/components, given by its name, JSDoc,
 * Props declaration, the type imports that declaration needs, and its examples file. The kit's
 * other exports, such as its icons, have no card. A component added to the kit, with its JSDoc,
 * Props, examples file and line in the kit's index and examples, is here with no edit of this app.
 *
 * @throws PuniComponentUndocumented, PuniComponentPropsMissing or PuniComponentExamplesMissing of
 *   libs/puni/shared/typescript naming a component without JSDoc, Props or examples, which stops
 *   the build of the tree before any file is written.
 * @throws PuniUiDesignComponentUnexported naming a component the kit's index does not export.
 * @throws PuniUiDesignExamplesUnlisted naming a component whose examples file the kit's examples
 *   do not list, which its card would mount nothing from.
 * @throws PuniUiDesignPropsImportUnresolved naming a Props declaration that takes a name from a
 *   module of the kit.
 * @throws PuniUiDesignPropsTypeLocal naming a Props declaration that names a type its own module
 *   declares.
 */
export async function readKitComponents({
  kitSource,
  kitExports,
  listedExamples,
}: {
  readonly kitSource: string;
  readonly kitExports: Readonly<Record<string, unknown>>;
  /** The keys of the kit's `examples`. */
  readonly listedExamples: readonly string[];
}): Promise<readonly PuniCardComponent[]> {
  const fileSystem = createNodeFileSystem();
  const container = DiBag.createBuilder()
    .withInstalledModules([componentDocsModule])
    .withServices({ fileSystem: () => fileSystem })
    .buildContainer();
  try {
    const componentDocs = container.resolve('componentDocs');
    const found = listComponentModules(fileSystem, join(kitSource, 'components')).flatMap(
      (modulePath) => {
        const moduleText = fileSystem.readText(modulePath);
        const file = relative(kitSource, modulePath);
        return componentDocs.componentsOf(modulePath).map((doc): PuniCardComponent => {
          if (!Object.hasOwn(kitExports, doc.name)) {
            throw new PuniUiDesignComponentUnexported({ details: { file, name: doc.name } });
          }
          const examples = relative(kitSource, doc.examplesPath);
          if (!listedExamples.includes(examples)) {
            throw new PuniUiDesignExamplesUnlisted({
              details: { component: doc.name, file: examples },
            });
          }
          return {
            name: doc.name,
            examples,
            docText: doc.docText,
            props: doc.props,
            typeImports: readTypeImports({
              component: doc.name,
              modulePath: file,
              moduleText,
              propsTypeNames: doc.propsTypeNames,
              propsLocalTypeNames: doc.propsLocalTypeNames,
            }),
          };
        });
      },
    );
    const byName = new Map(found.map((component) => [component.name, component]));
    return Object.keys(kitExports).flatMap((name) => byName.get(name) ?? []);
  } finally {
    await container.close();
  }
}

/**
 * The card of `component`: its marker, one root element and one script mounting every example of
 * its examples file from window.<namespace>.examples as it is, with a space between two. The frame
 * preloads tokens.css, bundle.css, the libraries and bundle.js, so the card links none of them.
 */
function card(namespace: string, component: PuniCardComponent): string {
  return [
    '<!-- @dsCard group="Components" height=120 -->',
    '<div id="root"></div>',
    '<script>',
    `const examples = window.${namespace}.examples[${JSON.stringify(component.examples)}];`,
    'const shown = Object.entries(examples).map(([name, example]) =>',
    "  React.createElement(React.Fragment, { key: name }, example, ' '),",
    ');',
    "ReactDOM.createRoot(document.getElementById('root')).render(shown);",
    '</script>',
    '',
  ].join('\n');
}

/**
 * The README of `component`: its JSDoc first, whose first sentence Claude Design shows as the
 * component's summary, then the x-import line that mounts it, as the probe artboard writes it, and
 * where its props, card and examples are.
 */
function componentReadme(namespace: string, component: PuniCardComponent): string {
  const { name } = component;
  return [
    component.docText,
    '',
    '## Mounting it',
    '',
    `\`${namespace}.${name}\` is the real component, which \`components/bundle.js\` sets; mount it with x-import and never draw a look-alike:`,
    '',
    '```html',
    `<x-import component-from-global-scope="${namespace}.${name}">${name}</x-import>`,
    '```',
    '',
    `Its props are \`${name}Props\` in \`${propsFile}\`. Its card, \`${cardPath(name)}\`, mounts each example of \`${namespace}.examples[${JSON.stringify(component.examples)}]\`.`,
    '',
  ].join('\n');
}

/**
 * components/index.d.ts: the type imports the Props declarations need, each once, then each
 * component's Props declaration word for word, in the order of `components`, and nothing else.
 */
function propsDeclarations(components: readonly PuniCardComponent[]): string {
  const imports = [...new Set(components.flatMap(({ typeImports }) => typeImports))];
  const declarations = components.map(({ props }) => props).join('\n\n');
  return `${imports.length === 0 ? '' : `${imports.join('\n')}\n\n`}${declarations}\n`;
}

/**
 * The files of the tree `components` give, by path under project/: each one's card and README, and
 * components/index.d.ts with every Props declaration. With no component there is no index.d.ts,
 * which would declare nothing.
 */
export function componentTreeFiles({
  namespace,
  components,
}: {
  readonly namespace: string;
  readonly components: readonly PuniCardComponent[];
}): ReadonlyMap<string, string> {
  return new Map([
    ...components.flatMap((component) => [
      [cardPath(component.name), card(namespace, component)] as const,
      [componentReadmePath(component.name), componentReadme(namespace, component)] as const,
    ]),
    ...(components.length === 0 ? [] : [[propsFile, propsDeclarations(components)] as const]),
  ]);
}

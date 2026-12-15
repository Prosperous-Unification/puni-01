import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const source = import.meta.dir;
const components = join(source, 'components');

/**
 * A component's declaration, as the reader that makes its card knows one: a function, a class, or a
 * constant holding a function or a call of memo, forwardRef or lazy, named `name`, a pattern, and
 * exported in place when `export` asks for it. With {@link listExportedNames}, which finds the
 * components exported by an `export { ... }` list as shadcn writes them, this is the kit's one
 * definition of an exported component, so every case that finds a component lives in this file.
 * componentDocs of libs/puni/shared/typescript (src/component-docs.resource.ts) holds the same rule
 * in its own form; a change to one is made to the other. A test here cannot import that reader,
 * since the base a build runs this file on resolves no alias of the kit.
 */
function matchComponentDeclarations(name: string, { exported }: { exported: boolean }): RegExp {
  const held = String.raw`\s*(?::[^=]+)?=\s*(?:\(|function\b|async\b|(?:React\.)?(?:memo|forwardRef|lazy)\b)`;
  return new RegExp(
    String.raw`^${exported ? String.raw`export\s+` : ''}(?:function\s+(${name})\b|class\s+(${name})\b|const\s+(${name})${held})`,
    'gmu',
  );
}

/**
 * The names an `export { ... }` list without `from` gives what `text` declares, as the local name
 * and the one importers use, which leaves types and the default export out.
 */
function listExportedNames(text: string): readonly { local: string; exported: string }[] {
  const lists = withoutComments(text).matchAll(/^export\s*\{([^}]*)\}\s*;?\s*$/gmu);
  return [...lists].flatMap(([, names = '']) =>
    names
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '' && !/^type\s/u.test(name))
      .flatMap((name) => {
        const [local = '', exported = local] = name.split(/\s+as\s+/u);
        return exported === 'default' ? [] : [{ local, exported }];
      }),
  );
}

/** The types a member may name beside React's own, written `React.Name`. */
const primitives = new Set([
  'string',
  'number',
  'boolean',
  'bigint',
  'true',
  'false',
  'null',
  'undefined',
  'void',
]);

/** The paths under src of the files that may hold a component: no test and no examples file. */
function listComponentFiles(): readonly string[] {
  if (!existsSync(components)) return [];
  return readdirSync(components, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/u.test(name) && !/\.(?:test|examples)\.tsx?$/u.test(name))
    .map((name) => relative(source, join(components, name)))
    .toSorted();
}

/** A JSDoc block that ends where the text does, but for white space. */
const closingJsdoc = /\/\*\*(?:[^*]|\*(?!\/))*\*\/\s*$/u;

/**
 * Each component `text` exports, in place or by an `export { ... }` list, under the name importers
 * use, with the text before its declaration.
 */
function findComponents(text: string): readonly { component: string; before: string }[] {
  const inPlace = [
    ...text.matchAll(matchComponentDeclarations('[A-Z]\\w*', { exported: true })),
  ].flatMap((match) => {
    const [, declared, ofClass, held] = match;
    const component = declared ?? ofClass ?? held;
    return component === undefined ? [] : [{ component, before: text.slice(0, match.index) }];
  });
  const listed = listExportedNames(text)
    .filter(({ exported }) => /^[A-Z]/u.test(exported))
    .flatMap(({ local, exported }) =>
      [...text.matchAll(matchComponentDeclarations(local, { exported: false }))]
        .slice(0, 1)
        .map((match) => ({ component: exported, before: text.slice(0, match.index) })),
    );
  return [...inPlace, ...listed];
}

/** Each exported component under src/components with the file that declares it. */
function listComponents(): readonly { file: string; component: string; before: string }[] {
  return listComponentFiles().flatMap((file) =>
    findComponents(readFileSync(join(source, file), 'utf8')).map((found) => ({ file, ...found })),
  );
}

/**
 * The names src/index.ts exports from each module under src/components, keyed by the module's path
 * under src without its extension, read from its `export { ... } from './components/<file>'` lines
 * alone, so that `export *` names nothing.
 */
function readIndexExports(): ReadonlyMap<string, readonly string[]> {
  const text = withoutComments(readFileSync(join(source, 'index.ts'), 'utf8'));
  const lines = text.matchAll(/^export\s*\{([^}]*)\}\s*from\s*'\.\/(components\/[^']+)';?$/gmu);
  return new Map(
    [...lines].map(([, names = '', module = '']) => [
      module,
      names
        .split(',')
        .map((name) => name.trim().replace(/^type\s+/u, ''))
        .map((name) => /\bas\s+(\w+)$/u.exec(name)?.[1] ?? name)
        .filter((name) => name !== ''),
    ]),
  );
}

/** The text between the brace at `open` and the one that closes it. */
function readBlock(text: string, open: number): string {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}') depth -= 1;
    if (depth === 0) return text.slice(open + 1, index);
  }
  return text.slice(open + 1);
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, '');
}

/** Why the member written `member` is not written out, if it is not. */
function judgeMember(member: string): string | undefined {
  const parts = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:\s*([\s\S]+)$/u.exec(member);
  if (parts === null) return `has a member that is no name and type: ${member}`;
  const [, name = '', type = ''] = parts;
  const unquoted = type.replace(/'[^']*'|"[^"]*"/gu, '');
  const named = unquoted.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/gu) ?? [];
  const foreign = named.filter((word) => !primitives.has(word) && !/^React\.\w+$/u.test(word));
  if (foreign.length > 0) {
    return `types ${name} with ${foreign.join(', ')}; use literals, primitives and React's named types`;
  }
  const rest = unquoted.replace(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/gu, '');
  if (/[^\s|<>,]/u.test(rest)) {
    return `types ${name} with ${type.trim()}; write a union of literals, a primitive or one of React's named types`;
  }
  return undefined;
}

/** Each member's name, or why the props of `component` are not declared with each written out. */
function readProps(text: string, component: string): { members: string[]; problems: string[] } {
  const props = `${component}Props`;
  const header = new RegExp(`^export\\s+(interface|type)\\s+${props}\\b([^{=]*)`, 'mu').exec(text);
  if (header === null) {
    return { members: [], problems: [`exports no interface ${props} for ${component}`] };
  }
  const [declaration, keyword, between = ''] = header;
  if (keyword === 'type') {
    return { members: [], problems: [`declares ${props} as a type; declare an interface`] };
  }
  if (between.trim() !== '') {
    return { members: [], problems: [`declares ${props} with ${between.trim()}; extend nothing`] };
  }
  const body = withoutComments(readBlock(text, header.index + declaration.length));
  const written = body
    .split(';')
    .map((member) => member.trim())
    .filter((member) => member !== '');
  return {
    members: written.flatMap(
      (member) => /^(?:readonly\s+)?([A-Za-z_$][\w$]*)/u.exec(member)?.[1] ?? [],
    ),
    problems: written.flatMap((member) => {
      const problem = judgeMember(member);
      return problem === undefined ? [] : [`${props} ${problem}`];
    }),
  };
}

test('[p20] PuniButton declares its props with every member written out', () => {
  const declared = listComponents();
  expect(declared.map(({ component }) => component)).not.toEqual([]);

  const problems = declared.flatMap(({ file, component }) =>
    readProps(readFileSync(join(source, file), 'utf8'), component).problems.map(
      (problem) => `${file}: ${problem}`,
    ),
  );
  expect(problems).toEqual([]);

  const button = 'components/button.tsx';
  expect([button, existsSync(join(source, button))]).toEqual([button, true]);
  const { members } = readProps(readFileSync(join(source, button), 'utf8'), 'PuniButton');
  const required = ['variant', 'size', 'asChild', 'disabled', 'type', 'onClick', 'className'];
  expect([...required, 'children'].filter((member) => !members.includes(member))).toEqual([]);
  expect(readFileSync(join(source, 'index.ts'), 'utf8')).toMatch(
    /^export \{[^}]*\bPuniButtonProps\b[^}]*\} from '\.\/components\/button';$/mu,
  );
});

test('[p20] every exported component has JSDoc and an examples file', () => {
  const components = listComponents();
  expect(components).not.toEqual([]);
  const problems = components.flatMap(({ file, component, before }) => {
    const examplesFile = file.replace(/\.tsx?$/u, '.examples.tsx');
    return [
      ...(closingJsdoc.test(before) ? [] : [`${file}: ${component} has no JSDoc`]),
      ...(existsSync(join(source, examplesFile))
        ? []
        : [`${file}: ${component} has no examples file ${examplesFile}`]),
    ];
  });
  expect(problems).toEqual([]);
});

test("[p20] the kit's index exports every component", () => {
  const components = listComponents();
  expect(components).not.toEqual([]);
  const exported = readIndexExports();
  const missing = components
    .filter(
      ({ file, component }) =>
        exported.get(file.replace(/\.tsx?$/u, ''))?.includes(component) !== true,
    )
    .map(
      ({ file, component }) =>
        `${file}: ${component} is not in an export { ... } from './${file.replace(/\.tsx?$/u, '')}' line of src/index.ts`,
    );
  expect(missing).toEqual([]);
});

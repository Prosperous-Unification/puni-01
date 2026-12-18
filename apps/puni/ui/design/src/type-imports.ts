import { PuniUiDesignPropsImportUnresolved, PuniUiDesignPropsTypeLocal } from './failures';

/** One name an import statement binds: as a namespace, as the default, or as a named import. */
interface PuniImportBinding {
  readonly kind: 'namespace' | 'default' | 'named';
  /** The name the module uses. */
  readonly local: string;
  /** The name the imported module exports it by, for a named import. */
  readonly imported: string;
  readonly specifier: string;
}

/** Block and line comments, which may hold an import's words without importing anything. */
function withoutComments(text: string): string {
  return text.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, '');
}

/** The names `clause`, the text between `import` and `from`, binds from `specifier`. */
function listClauseBindings(clause: string, specifier: string): readonly PuniImportBinding[] {
  const unmarked = clause.replace(/^type\s+/u, '').trim();
  const namespace = /\*\s*as\s+([\w$]+)/u.exec(unmarked)?.[1];
  const named = /\{([^}]*)\}/u.exec(unmarked)?.[1];
  const head = unmarked.split(/[{*]/u, 1)[0]?.replace(/,\s*$/u, '').trim() ?? '';
  const bind = (kind: PuniImportBinding['kind'], local: string, imported: string) => ({
    kind,
    local,
    imported,
    specifier,
  });
  return [
    ...(head === '' ? [] : [bind('default', head, 'default')]),
    ...(namespace === undefined ? [] : [bind('namespace', namespace, '*')]),
    ...(named ?? '')
      .split(',')
      .map((part) => part.trim().replace(/^type\s+/u, ''))
      .filter((part) => part !== '')
      .map((part) => {
        const [imported = part, local = imported] = part.split(/\s+as\s+/u);
        return bind('named', local, imported);
      }),
  ];
}

/** Every name the import statements of `moduleText` bind, in the order they stand. */
function listImportBindings(moduleText: string): readonly PuniImportBinding[] {
  const statements = withoutComments(moduleText).matchAll(
    /^import\s+([^'";]+?)\s+from\s+['"]([^'"]+)['"]\s*;?/gmu,
  );
  return [...statements].flatMap(([, clause = '', specifier = '']) =>
    listClauseBindings(clause, specifier),
  );
}

/** `binding` as a type import of its own. */
function typeImportOf({ kind, local, imported, specifier }: PuniImportBinding): string {
  const from = `from '${specifier}';`;
  if (kind === 'namespace') return `import type * as ${local} ${from}`;
  if (kind === 'default') return `import type ${local} ${from}`;
  return `import type { ${imported === local ? local : `${imported} as ${local}`} } ${from}`;
}

/**
 * The type imports a Props declaration of the module whose text is `moduleText` needs to stand
 * alone in components/index.d.ts: one statement for each name the module imports and
 * `propsTypeNames`, the names the declaration refers to as types, hold, such as
 * `import type * as React from 'react';` for one that names `React.ReactNode`.
 *
 * @throws PuniUiDesignPropsImportUnresolved naming a name the declaration takes from a module of
 *   the kit, a relative specifier, which index.d.ts, standing apart from the kit, cannot resolve.
 * @throws PuniUiDesignPropsTypeLocal naming the first of `propsLocalTypeNames`, the names the
 *   module declares itself, which index.d.ts holds no declaration of.
 */
export function readTypeImports({
  component,
  modulePath,
  moduleText,
  propsTypeNames,
  propsLocalTypeNames,
}: {
  readonly component: string;
  readonly modulePath: string;
  readonly moduleText: string;
  readonly propsTypeNames: readonly string[];
  readonly propsLocalTypeNames: readonly string[];
}): readonly string[] {
  const [local] = propsLocalTypeNames;
  if (local !== undefined) {
    throw new PuniUiDesignPropsTypeLocal({ details: { component, name: local, modulePath } });
  }
  const named = new Set(propsTypeNames);
  const needed = listImportBindings(moduleText).filter(({ local }) => named.has(local));
  for (const { local, specifier } of needed) {
    if (specifier.startsWith('.')) {
      throw new PuniUiDesignPropsImportUnresolved({
        details: { component, name: local, specifier, modulePath },
      });
    }
  }
  return needed.map(typeImportOf);
}

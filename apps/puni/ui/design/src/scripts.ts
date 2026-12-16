import { join } from 'node:path';
import type { BunPlugin } from 'bun';
import {
  PuniUiDesignBuildFailed,
  PuniUiDesignFileRefused,
  PuniUiDesignReactImportUnknown,
} from './failures';

/** Each React module the kit imports and the page's global bundle.js reads it from. */
const pageGlobals: Readonly<Record<string, string>> = {
  react: 'React',
  'react-dom': 'ReactDOM',
  'react-dom/client': 'ReactDOM',
  'react/jsx-runtime': 'ReactJSXRuntime',
};

const pageGlobal = 'puni-page-global';

/** Resolves every import of React, React DOM and their subpaths to the page's global. */
const reactFromPage: BunPlugin = {
  name: 'puni-react-from-page',
  setup(build) {
    build.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/u }, ({ path }) => ({
      path,
      namespace: pageGlobal,
    }));
    build.onLoad({ filter: /.*/u, namespace: pageGlobal }, ({ path }) => {
      const global = pageGlobals[path];
      if (global === undefined) {
        throw new PuniUiDesignReactImportUnknown({
          details: { specifier: path, known: Object.keys(pageGlobals) },
        });
      }
      return { contents: `module.exports = window.${global};`, loader: 'js' };
    });
  },
};

/** One classic script built from `entry`, minified, with React's production build. */
async function buildClassicScript({
  entry,
  file,
  define = {},
  plugins = [],
}: {
  readonly entry: string;
  readonly file: string;
  readonly define?: Readonly<Record<string, string>>;
  readonly plugins?: readonly BunPlugin[];
}): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    format: 'iife',
    target: 'browser',
    minify: true,
    throw: false,
    define: { 'process.env.NODE_ENV': '"production"', ...define },
    plugins: [...plugins],
  });
  const [output] = built.outputs;
  if (!built.success || output === undefined || built.outputs.length !== 1) {
    const logs = built.logs.map((log) => log.message).join('\n');
    throw new PuniUiDesignBuildFailed({ details: { file, logs } });
  }
  return output.text();
}

/** The format's cap on a file of the tree, in bytes; `name` is its path in the tree. */
function refuseOversize(name: string, text: string, megabytes: number): void {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > megabytes * 1_000_000) {
    throw new PuniUiDesignFileRefused({
      details: {
        file: name,
        problem: `it has ${String(bytes)} bytes, over ${String(megabytes)} MB`,
      },
    });
  }
}

/** components/lib/react19.js: React 19 and React DOM 19 with its client, at most 2 MB. */
export async function buildReact19(): Promise<string> {
  const file = 'components/lib/react19.js';
  const text = await buildClassicScript({ entry: 'react19.ts', file });
  refuseOversize(file, text, 2);
  return text;
}

/**
 * components/bundle.js: the kit as one classic script after `header`, React taken from the page,
 * with no literal `</script` or `<!--`, which would end or comment out a script it is inlined in,
 * at most 6 MB.
 */
export async function buildBundle({
  header,
  pinnedReactMajor,
  commit,
}: {
  readonly header: string;
  readonly pinnedReactMajor: string;
  readonly commit: string;
}): Promise<string> {
  const file = 'components/bundle.js';
  const script = await buildClassicScript({
    entry: 'bundle-entry.ts',
    file,
    define: {
      puniPinnedReactMajor: `"${pinnedReactMajor}"`,
      puniSourceCommit: `"${commit}"`,
    },
    plugins: [reactFromPage],
  });
  const text = `${header}\n${script}`;
  for (const literal of [/<\/script/iu, /<!--/u]) {
    if (literal.test(text)) {
      throw new PuniUiDesignFileRefused({
        details: { file, problem: `it holds the literal ${literal.source}` },
      });
    }
  }
  refuseOversize(file, text, 6);
  return text;
}

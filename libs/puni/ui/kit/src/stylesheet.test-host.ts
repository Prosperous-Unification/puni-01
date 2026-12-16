// Builds one stylesheet with Tailwind's compiler, compile of @tailwindcss/node over the candidates
// Scanner of @tailwindcss/oxide finds in its sources, and writes the CSS to stdout. The kit's tests
// start it by path, as a child process, so that no test file imports the compiler, and so that a
// case can build with the NODE_ENV it needs: bun test sets `test`, under which the compiler leaves
// out its version comment.
import { dirname, resolve } from 'node:path';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';

const [stylesheet] = process.argv.slice(2);
if (stylesheet === undefined) {
  throw new Error('stylesheet.test-host.ts takes the path of the stylesheet to build');
}

const from = resolve(stylesheet);
const base = dirname(from);
const compiler = await compile(await Bun.file(from).text(), {
  base,
  from,
  onDependency: () => undefined,
});
// `source(none)` on the import of tailwindcss leaves the stylesheet's own @source rules alone.
const { root } = compiler;
const rootSources =
  root === 'none' ? [] : [{ ...(root ?? { base, pattern: '**/*' }), negated: false }];
const scanner = new Scanner({ sources: [...rootSources, ...compiler.sources] });
process.stdout.write(compiler.build(scanner.scan()));

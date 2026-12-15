import { dirname } from 'node:path';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import type { BunPlugin } from 'bun';

/** Tailwind v4 for Bun: bun-plugin-tailwind's peer, npm `bun`, is a stub after --ignore-scripts. */
export const tailwindPlugin: BunPlugin = {
  name: 'puni-tailwind',
  setup(build) {
    build.onLoad({ filter: /\.css$/u }, async ({ path }) => {
      const base = dirname(path);
      const compiler = await compile(await Bun.file(path).text(), {
        base,
        from: path,
        onDependency: () => undefined,
      });
      const { root } = compiler;
      const rootSources =
        root === 'none' ? [] : [{ ...(root ?? { base, pattern: '**/*' }), negated: false }];
      const scanner = new Scanner({ sources: [...rootSources, ...compiler.sources] });
      return { contents: compiler.build(scanner.scan()), loader: 'css' };
    });
  },
};

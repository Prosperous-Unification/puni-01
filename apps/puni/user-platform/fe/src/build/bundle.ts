import { mkdir, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { PuniFeAssetsMissing, PuniFeBuildFailed } from '../failures';
import { tailwindPlugin } from './tailwind';

export type PuniFeMode = 'production' | 'development';

export interface PuniFeBundle {
  readonly page: string;
  readonly assets: ReadonlyMap<string, Blob>;
}

/** Under which every asset is served; no route of auth starts with it. */
export const assetPrefix = '/_fe/';
const pageFile = 'index.html';
export const sourceDirectory = join(import.meta.dir, '..');

export async function bundlePages(mode: PuniFeMode): Promise<PuniFeBundle> {
  const built = await Bun.build({
    entrypoints: [join(sourceDirectory, pageFile)],
    target: 'browser',
    publicPath: assetPrefix,
    minify: mode === 'production',
    define: { 'process.env.NODE_ENV': JSON.stringify(mode) },
    plugins: [tailwindPlugin],
    throw: false,
  });
  if (!built.success) {
    throw new PuniFeBuildFailed({ details: { problems: built.logs.map(String) } });
  }
  const page = built.outputs.find(({ path }) => basename(path) === pageFile);
  if (page === undefined) {
    throw new PuniFeBuildFailed({ details: { problems: [`no ${pageFile} among its outputs`] } });
  }
  const assets = built.outputs
    .filter((output) => output !== page)
    .map((output) => [`${assetPrefix}${basename(output.path)}`, output] as const);
  return { page: await page.text(), assets: new Map(assets) };
}

export async function writeBundle(directory: string, { page, assets }: PuniFeBundle) {
  await mkdir(directory, { recursive: true });
  await Bun.write(join(directory, pageFile), page);
  for (const [path, asset] of assets) {
    await Bun.write(join(directory, path.slice(assetPrefix.length)), asset);
  }
}

export async function readBundle(directory: string): Promise<PuniFeBundle> {
  const pagePath = join(directory, pageFile);
  if (!(await Bun.file(pagePath).exists())) {
    throw new PuniFeAssetsMissing({ details: { directory } });
  }
  const names = (await readdir(directory)).filter((name) => name !== pageFile);
  const assets = names.map((name): [string, Blob] => [
    `${assetPrefix}${name}`,
    Bun.file(join(directory, name)),
  ]);
  return { page: await Bun.file(pagePath).text(), assets: new Map(assets) };
}

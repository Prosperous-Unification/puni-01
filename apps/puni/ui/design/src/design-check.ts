import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { describeCause } from '@puni-monorepo/shared-failures';
import { checkCanvasText, formatCanvasFinding } from './canvas-check';
import { PuniUiDesignCheckNoCanvas, PuniUiDesignCheckPathUnread } from './failures';

const canvasFile = /\.(?:html|css)$/u;

/** Runs `read`, failing with the path it could not read and why. */
function readPath<Read>(path: string, read: () => Read): Read {
  try {
    return read();
  } catch (caught) {
    throw new PuniUiDesignCheckPathUnread({
      details: { path, reason: describeCause(caught) },
      cause: caught,
    });
  }
}

/**
 * The canvas files `path` names: itself, or the .html and .css files under it, leaving out a
 * canvas's ds/ folder, the installed system, which is checked where it is built.
 */
function listCanvasFiles(path: string): readonly string[] {
  const directory = readPath(path, () => statSync(path).isDirectory());
  const files = directory
    ? readPath(path, () => readdirSync(path, { recursive: true, encoding: 'utf8' }))
        .filter((name) => canvasFile.test(name) && !/(?:^|\/)(?:ds|node_modules)\//u.test(name))
        .toSorted()
        .map((name) => join(path, name))
    : [path].filter((name) => canvasFile.test(name));
  if (files.length === 0) throw new PuniUiDesignCheckNoCanvas({ details: { path } });
  return files;
}

/**
 * `puni dash ui design-check`'s program: checks each canvas file the paths name, read from the
 * working directory, against the kit's design rules (canvas-check.ts). It prints one line for each
 * finding and exits 1, or a summary and exits 0; a path it cannot read, or that holds no canvas
 * file, stops it before it checks any.
 */
function checkCanvases(paths: readonly string[]): void {
  const files = paths.flatMap(listCanvasFiles);
  const findings = files.flatMap((file) =>
    checkCanvasText(
      file,
      readPath(file, () => readFileSync(file, 'utf8')),
    ).map((finding) => formatCanvasFinding(file, finding)),
  );
  for (const line of findings) console.log(line);
  const counted = `${String(files.length)} canvas file${files.length === 1 ? '' : 's'}`;
  if (findings.length === 0) console.log(`design-check: ${counted} keep every checked design rule`);
  else {
    const plural = findings.length === 1 ? '' : 's';
    console.log(`design-check: ${String(findings.length)} finding${plural} in ${counted}`);
  }
  process.exitCode = findings.length === 0 ? 0 : 1;
}

checkCanvases(parseArgs({ allowPositionals: true }).positionals);

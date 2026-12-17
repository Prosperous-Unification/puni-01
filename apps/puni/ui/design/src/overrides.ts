import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { PuniUiDesignOverrideUnknown, PuniUiDesignOverridesAbsent } from './failures';

/**
 * The environment variable naming a directory whose files stand in for the command's own, so that
 * a build is tried on other inputs without a change to the repository: another theme, or a file of
 * the tree as if built otherwise. `puni dash ui design-system` runs the design app in its own
 * environment, so the variable reaches it through the command; unset, the command reads and builds
 * its own files.
 */
export const overridesVariable = 'PUNI_UI_DESIGN_OVERRIDES';

/**
 * The files a directory of overrides may hold, by path in it: theme.css in place of the kit's
 * theme, read for tokens.json, tokens.css and the role colours of bundle.css, and the files under
 * project/ the command builds, each taken as it is in place of what the command builds.
 */
const overridable = [
  'theme.css',
  'components/lib/react19.js',
  'components/bundle.js',
  'components/bundle.css',
] as const;

/** A file of the command a directory of overrides stands in for. */
export type PuniOverridableFile = (typeof overridable)[number];

function isOverridable(file: string): file is PuniOverridableFile {
  return (overridable as readonly string[]).includes(file);
}

/**
 * The files of `directory`, the value of {@link overridesVariable}, that stand in for the
 * command's, each by its path in the directory to its absolute path; none when the variable is
 * unset or empty.
 *
 * @throws PuniUiDesignOverridesAbsent when `directory` names no directory.
 * @throws PuniUiDesignOverrideUnknown naming a file that stands in for none of the command's.
 */
export function readOverrides(
  directory: string | undefined,
): ReadonlyMap<PuniOverridableFile, string> {
  if (directory === undefined || directory === '') return new Map();
  const base = resolve(directory);
  if (statSync(base, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new PuniUiDesignOverridesAbsent({ details: { variable: overridesVariable, directory } });
  }
  const files = readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(base, join(entry.parentPath, entry.name)));
  return new Map(
    files.map((file): [PuniOverridableFile, string] => {
      if (!isOverridable(file)) {
        throw new PuniUiDesignOverrideUnknown({ details: { file, known: overridable } });
      }
      return [file, join(base, file)];
    }),
  );
}

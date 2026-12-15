import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniCanaryBuild } from './canary';

/** The files of the canary that its image runs; its tests and this builder stay out. */
const runFiles = ['main.ts', 'canary.ts'];

/** Letters, digits, dots and hyphens, so that each goes into the bunfig as it is given. */
const plainValue = /^[0-9A-Za-z.-]+$/u;

/**
 * Writes the canary as its image holds it into `out`, and returns the bun command line that
 * starts it there: its code, and a bunfig.toml whose defines put in `build` at build time, so the
 * running code says what it is whatever its image is named. Bun applies them as it loads the code.
 */
export function buildCanary(build: PuniCanaryBuild, out: string): readonly string[] {
  mkdirSync(out, { recursive: true });
  for (const file of runFiles) cpSync(join(import.meta.dir, file), join(out, file));
  const defines = [
    ['PUNI_CANARY_VERSION', build.version],
    ['PUNI_CANARY_COMMIT', build.commit],
  ].map(([name = '', value = '']) => `${name} = ${JSON.stringify(JSON.stringify(value))}\n`);
  writeFileSync(join(out, 'bunfig.toml'), `[define]\n${defines.join('')}`);
  return ['bun', `--config=${join(out, 'bunfig.toml')}`, join(out, 'main.ts')];
}

/** The build that `VERSION` and `COMMIT` give, as the image's build does, or what is wrong with them. */
function buildOfSettings(
  version: string,
  commit: string | undefined,
): PuniCanaryBuild | { readonly problem: string } {
  if (!plainValue.test(version)) {
    return { problem: 'give VERSION as puni dash ci version prints it' };
  }
  if (commit === undefined || !/^[0-9a-f]{40,64}$/u.test(commit)) {
    return { problem: 'give COMMIT as the full id of the commit built' };
  }
  return { version, commit };
}

/** The build of the checkout this file stands in, as `puni dash ci version` and git give it. */
function buildOfCheckout(): PuniCanaryBuild | { readonly problem: string } {
  const root = join(import.meta.dir, '../../../..');
  const read = (argv: readonly string[]) => {
    const ran = Bun.spawnSync([...argv], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    return ran.exitCode === 0 ? ran.stdout.toString().trim() : undefined;
  };
  const cli = join(root, 'apps/puni/cli/src/entrypoint.ts');
  const version = read([process.execPath, cli, 'dash', 'ci', 'version']);
  if (version === undefined) {
    return {
      problem: `puni dash ci version did not print the version in ${root}; give VERSION and COMMIT where there is no checkout`,
    };
  }
  return buildOfSettings(version, read(['git', 'rev-parse', '--verify', 'HEAD']));
}

// The image's build runs it by path with VERSION and COMMIT, since it has no checkout; the
// project's build target, in a checkout, without them.
if (import.meta.main) {
  const { VERSION: version, COMMIT: commit } = process.env;
  const build = version === undefined ? buildOfCheckout() : buildOfSettings(version, commit);
  const [out] = process.argv.slice(2);
  if ('problem' in build || out === undefined) {
    // eslint-disable-next-line puni/scrubbed-writes -- the builder's own words, which name a setting and never its value
    const said = 'problem' in build ? build.problem : 'give the directory to write the canary to';
    process.stderr.write(`the canary cannot be built: ${said}\n`);
    process.exitCode = 1;
  } else {
    buildCanary(build, out);
  }
}

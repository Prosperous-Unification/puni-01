import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readManifest(path: string): Record<string, unknown> {
  const content: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isMapping(content)) throw new Error(`${path} must describe a package`);
  return content;
}

/** Refuse an incomplete install, including optional native packages npm can skip after a checksum error. */
function checkInstalled(directory: string): void {
  const packages = readManifest(join(directory, 'package-lock.json'))['packages'];
  if (!isMapping(packages)) throw new Error('package-lock.json lacks its packages map');
  const report: unknown = process.report.getReport();
  const header = isMapping(report) ? report['header'] : undefined;
  if (!isMapping(header)) throw new Error('Bun could not report its runtime platform');
  const libc = typeof header['glibcVersionRuntime'] === 'string' ? 'glibc' : 'musl';
  const fits = (allowed: unknown, value: string) =>
    allowed === undefined || (Array.isArray(allowed) && allowed.includes(value));
  const problems: string[] = [];
  for (const [path, entry] of Object.entries(packages)) {
    if (path === '') continue;
    if (!isMapping(entry)) throw new Error(`package-lock.json has no definition for ${path}`);
    if (entry['dev'] === true) continue;
    if (
      !fits(entry['os'], process.platform) ||
      !fits(entry['cpu'], process.arch) ||
      !fits(entry['libc'], libc)
    ) {
      continue;
    }
    const manifest = join(directory, path, 'package.json');
    const version = entry['version'];
    if (typeof version !== 'string')
      throw new Error(`package-lock.json has no version for ${path}`);
    const installed = existsSync(manifest) ? readManifest(manifest)['version'] : undefined;
    if (installed !== version)
      problems.push(
        `${path}: locked ${version}, installed ${typeof installed === 'string' ? installed : 'nothing'}`,
      );
  }
  if (problems.length > 0) {
    throw new Error(`the packages are not installed as locked:\n${problems.join('\n')}`);
  }
}

/** Install the locked dependencies, then write the marker only after verification passes. */
export function installLockedPackages(directory: string): void {
  const child = Bun.spawnSync(
    ['/usr/local/bin/npm', 'ci', '--omit=dev', '--no-fund', '--no-audit'],
    {
      cwd: directory,
      stdout: 2,
      stderr: 'inherit',
    },
  );
  if (child.exitCode !== 0) throw new Error(`npm ci exited ${String(child.exitCode)}`);
  checkInstalled(directory);
  writeFileSync(join(directory, '.puni-installed'), '');
}

if (import.meta.main) {
  try {
    installLockedPackages(process.cwd());
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

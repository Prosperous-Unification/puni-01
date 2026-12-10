import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { installLockedPackages } from './locked-packages';

/** Check this lock's install as OpenClaw's account before switching the live symlink. */
function install(): void {
  const [, , layout, lock, version] = Bun.argv;
  if (!layout || !lock || !/^[a-f0-9]{40}$/u.test(lock) || !version) {
    throw new Error('usage: bun openclaw-install.ts LAYOUT LOCK VERSION');
  }
  if (process.getuid?.() === 0) throw new Error("run as OpenClaw's account, not root");
  const home = Bun.env['HOME'];
  if (!home) throw new Error("set HOME to OpenClaw's home directory");
  const installs = join(home, '.local/share/puni-openclaw');
  const directory = join(installs, lock);
  const bin = join(home, '.local/bin');
  let changed = false;
  for (const path of [bin, directory]) {
    if (mkdirSync(path, { recursive: true }) !== undefined) changed = true;
  }

  if (!existsSync(join(directory, '.puni-installed'))) {
    for (const name of ['package.json', 'package-lock.json']) {
      copyFileSync(join(layout, name), join(directory, name));
    }
    installLockedPackages(directory);
    changed = true;
  }

  const target = join(directory, 'node_modules/.bin/openclaw');
  const child = Bun.spawnSync([target, '--version'], { stderr: 'inherit' });
  const printed = child.stdout.toString().trim();
  if (child.exitCode !== 0) throw new Error(`OpenClaw --version exited ${String(child.exitCode)}`);
  if (!printed.includes(version))
    throw new Error(`OpenClaw prints '${printed}', not its locked version ${version}`);

  const live = join(bin, 'openclaw');
  const linked = lstatSync(live, { throwIfNoEntry: false })?.isSymbolicLink()
    ? readlinkSync(live)
    : undefined;
  if (linked !== target) {
    const temporary = mkdtempSync(join(bin, '.puni-openclaw-'));
    try {
      const link = join(temporary, 'openclaw');
      symlinkSync(target, link);
      renameSync(link, live);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
    changed = true;
  }

  for (const name of readdirSync(installs)) {
    if (name === lock || !/^[a-f0-9]{40}$/u.test(name)) continue;
    rmSync(join(installs, name), { recursive: true, force: true });
    changed = true;
  }
  if (changed) console.log('changed');
}

try {
  install();
} catch (error) {
  console.error(`puni-openclaw-install: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

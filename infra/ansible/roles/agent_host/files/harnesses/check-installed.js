// Fails unless every package the lock names for this machine is installed at its locked version.
// npm ci skips an optional package whose checksum differs from the lock, with only a warning. The
// harnesses' native programs are optional packages, so that would leave a harness without its
// program while the install reports success. Run from the directory that holds the lock.
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const libc = process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl';
const fits = (allowed, value) => allowed === undefined || allowed.includes(value);
const missing = [];
for (const [path, entry] of Object.entries(lock.packages)) {
  if (path === '' || entry.dev) continue;
  if (
    !fits(entry.os, process.platform) ||
    !fits(entry.cpu, process.arch) ||
    !fits(entry.libc, libc)
  ) {
    continue;
  }
  let version = 'nothing';
  try {
    version = JSON.parse(readFileSync(`${path}/package.json`, 'utf8')).version;
  } catch {
    // Not installed: reported below as 'nothing'.
  }
  if (version !== entry.version)
    missing.push(`${path}: locked ${entry.version}, installed ${version}`);
}
if (missing.length > 0) {
  console.error(`the harnesses are not installed as locked:\n${missing.join('\n')}`);
  process.exit(1);
}

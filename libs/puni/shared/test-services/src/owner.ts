import { errnoOf } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from './contract';

type PuniProcessFiles = Pick<PuniFileSystem, 'readText' | 'readLink'>;

/** The id of a process and when it started, which no other process has until the machine restarts. */
function readProcess(files: PuniProcessFiles, id: string): string | undefined {
  try {
    const stat = files.readText(`/proc/${id}/stat`);
    // After the name in parentheses, which may itself hold spaces, the start is the 20th field.
    const started = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? '';
    return `${stat.split(' ', 1)[0] ?? ''} ${started}`;
  } catch (cause) {
    if (['ENOENT', 'ESRCH'].includes(errnoOf(cause) ?? '')) return undefined;
    throw cause;
  }
}

/** What a process id and its start time are told by: this start of the machine, and the namespace. */
function readProcessScope(files: PuniProcessFiles): string {
  const boot = files.readText('/proc/sys/kernel/random/boot_id');
  return `${boot.trim()} ${files.readLink('/proc/self/ns/pid')}`;
}

/** The process that reads through `files`, as a container's owner label names it. */
export function readProcessOwner(files: PuniProcessFiles): string {
  return `${readProcessScope(files)} ${readProcess(files, 'self') ?? ''}`;
}

/**
 * Whether `owner`, recorded on this machine, names a start of it other than the current one,
 * which can only be an earlier one, so its process has ended. {@link isProcessOwnerGone} answers
 * false for such an owner, as it cannot be seen from here; a caller that knows the owner was
 * recorded on this machine, as a lock file in its state directory is, asks this too.
 */
export function isProcessOwnerFromEarlierBoot(owner: string, files: PuniProcessFiles): boolean {
  const recorded = /^(\S+) \S+ \d+ \d+$/u.exec(owner)?.[1];
  const boot = files.readText('/proc/sys/kernel/random/boot_id').trim();
  return recorded !== undefined && recorded !== boot;
}

/** Whether `owner` is a process that could be seen here if it still ran, and is not. */
export function isProcessOwnerGone(owner: string, files: PuniProcessFiles): boolean {
  const scope = `${readProcessScope(files)} `;
  if (!owner.startsWith(scope)) return false;
  const started = owner.slice(scope.length);
  const id = /^(\d+) \d+$/u.exec(started)?.[1];
  return id !== undefined && readProcess(files, id) !== started;
}

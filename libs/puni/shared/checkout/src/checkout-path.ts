import { posix } from 'node:path';
import { PuniCheckoutPathRefused } from './failures';
import { leavesRoot } from './paths';

export function refuse(path: string, reason: string): never {
  throw new PuniCheckoutPathRefused({ details: { path, reason } });
}

export function normalise(path: string): string {
  const normal = posix.normalize(path);
  if (posix.isAbsolute(normal) || leavesRoot(normal)) {
    refuse(path, 'is not a path inside the checkout');
  }
  return normal;
}

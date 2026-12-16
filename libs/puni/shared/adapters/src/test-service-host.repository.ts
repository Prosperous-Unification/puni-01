import type { PuniTestServiceHost } from '@puni-monorepo/shared-ports';

// The helper reads its stdin, whose only writer is this process, so it reaches the end of it
// once this process is gone; then it runs the argv it was given.
const runOnceStdinCloses = 'cat > /dev/null; exec "$@"';

export function createTestServiceHost(): PuniTestServiceHost {
  return {
    releaseWithThisProcess(argv) {
      Bun.spawn(['sh', '-c', runOnceStdinCloses, 'sh', ...argv], {
        cwd: '/',
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'ignore',
        detached: true,
      }).unref();
    },
  };
}

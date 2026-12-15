import { canaryStartOf, serveCanary } from './canary';

// Put in at build time by the defines of the bunfig.toml that `buildCanary` writes; absent where
// the canary runs without it.
declare const PUNI_CANARY_VERSION: string | undefined;
declare const PUNI_CANARY_COMMIT: string | undefined;

const start = canaryStartOf(
  {
    ...(typeof PUNI_CANARY_VERSION === 'string' ? { version: PUNI_CANARY_VERSION } : {}),
    ...(typeof PUNI_CANARY_COMMIT === 'string' ? { commit: PUNI_CANARY_COMMIT } : {}),
  },
  process.env,
);
if ('problem' in start) {
  // eslint-disable-next-line puni/scrubbed-writes -- the canary's own words, naming a setting and never its value; the canary imports no library, so its image holds only its own files
  process.stderr.write(`canary cannot start: ${start.problem}\n`);
  process.exitCode = 1;
} else {
  const server = serveCanary(start);
  process.stdout.write(
    `canary ${start.build.version} (${start.environment}): listening on port ${String(server.port)}\n`,
  );
  // The cluster stops a pod by SIGTERM: requests under way are answered, then it ends with 0. A
  // stop that fails is an unhandled rejection, which ends it with 1 and says why.
  process.once('SIGTERM', () => {
    void server.stop().then(() => process.stdout.write('canary: stopped\n'));
  });
}

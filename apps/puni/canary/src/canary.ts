/** The environments of the cluster; the setting `PUNI_ENVIRONMENT` names the one a canary serves. */
const environments = ['dev0', 'stag', 'prod'] as const;

type PuniCanaryEnvironment = (typeof environments)[number];

export interface PuniCanaryBuild {
  /** As `puni dash ci version` printed it for the commit built. */
  readonly version: string;
  /** In full. */
  readonly commit: string;
}

interface PuniCanaryStart {
  readonly build: PuniCanaryBuild;
  readonly environment: PuniCanaryEnvironment;
}

const isEnvironment = (named: string): named is PuniCanaryEnvironment =>
  environments.some((environment) => environment === named);

/**
 * What a canary starts with, or the problem that stops its start: a build that was put in at
 * build time, and an environment its settings name.
 */
export function canaryStartOf(
  build: Partial<PuniCanaryBuild>,
  settings: Readonly<Record<string, string | undefined>>,
): PuniCanaryStart | { readonly problem: string } {
  const { version, commit } = build;
  if (version === undefined || commit === undefined) {
    return {
      problem:
        'it was started without its version and commit; build it as its Dockerfile does, by src/build.ts, and start it by the command line that gives',
    };
  }
  const named = settings['PUNI_ENVIRONMENT'];
  const expected = `set it to ${environments.slice(0, -1).join(', ')} or ${environments.at(-1) ?? ''}`;
  if (named === undefined || named === '') {
    return { problem: `the setting PUNI_ENVIRONMENT is not given; ${expected}` };
  }
  if (!isEnvironment(named)) {
    return { problem: `the setting PUNI_ENVIRONMENT names no environment; ${expected}` };
  }
  return { build: { version, commit }, environment: named };
}

/**
 * GET /health answers 200 while it serves; GET /version answers its version, commit and
 * environment. Any other path is 404. It listens where Bun's default puts it: the port of the
 * setting `PORT`, or else 3000, the port of its unit.
 */
export function serveCanary({ build, environment }: PuniCanaryStart) {
  const answer = { version: build.version, commit: build.commit, environment };
  return Bun.serve({
    routes: {
      '/health': { GET: () => new Response('ok\n') },
      '/version': { GET: () => Response.json(answer) },
    },
    fetch: () => new Response('not found\n', { status: 404 }),
  });
}

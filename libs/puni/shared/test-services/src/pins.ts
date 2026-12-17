import { type } from 'arktype';
import { parse } from 'yaml';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from './contract';
import { PuniPinnedServiceRefused } from './failures';
import { type PuniTestService, serviceVariables } from './services';

const workflowPath = '.github/workflows/ci.yml';
const service = type({
  image: type(/@sha256:[\da-f]{64}$/u).describe('an image pinned by its digest'),
  'command?': 'string',
  env: 'Record<string, string>',
  ports: 'string[] == 1',
  options: 'string',
});
const integrationWorkflow = type({
  jobs: {
    integration: {
      services: { postgres: service, keycloak: service },
      env: { PUNI_TEST_POSTGRES_URL: 'string', PUNI_TEST_KEYCLOAK_URL: 'string' },
    },
  },
});

/** The words of a command line, where double quotes keep spaces and a backslash is itself. */
function wordsOf(line: string): readonly string[] {
  return [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map(([, quoted, plain]) => quoted ?? plain ?? '');
}

function parseWorkflow(path: string, text: string): unknown {
  try {
    return parse(text);
  } catch (cause) {
    const problems = [`it is not YAML: ${describeCause(cause)}`];
    throw new PuniPinnedServiceRefused({ details: { path, problems }, cause });
  }
}

/**
 * How CI's integration job in the checkout at `root` runs `name` and is told of it, with `secret`
 * for its run id. The root is passed, not found from this file, so a bundle reads the checkout too.
 */
export function readPinnedService(
  files: Pick<PuniFileSystem, 'exists' | 'readText'>,
  root: string,
  name: PuniTestService,
  secret: string,
) {
  const path = `${root.replace(/\/+$/u, '')}/${workflowPath}`;
  if (!files.exists(path)) {
    throw new PuniPinnedServiceRefused({ details: { path, problems: ['the file is missing'] } });
  }
  const text = files.readText(path).replaceAll('${{ github.run_id }}', secret);
  const workflow = integrationWorkflow(parseWorkflow(path, text));
  if (workflow instanceof type.errors) {
    const problems = [...workflow].map(({ propString, message }) =>
      propString === '' ? message : `${propString} ${message}`,
    );
    throw new PuniPinnedServiceRefused({ details: { path, problems } });
  }
  const { services, env } = workflow.jobs.integration;
  const { image, command = '', env: settings, ports, options } = services[name];
  return {
    image,
    options: wordsOf(options),
    command: wordsOf(command),
    settings: Object.entries(settings).map(([setting, value]) => `${setting}=${value}`),
    containerPort: ports[0]?.split(':').at(-1) ?? '',
    url: new URL(env[serviceVariables[name]]),
  };
}

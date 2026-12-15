import { posix } from 'node:path';
import type {
  PuniCheckoutFilesResource,
  PuniProjectScopeResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniBrowserTestsResource } from './contract';
import { PuniUiBrowserTestsAbsent, PuniUiProjectUnknown } from './failures';

const browserTestName = /\.browser\.test\.tsx?$/u;

/** In milliseconds; the limit the `test-browser` target default of nx.json has. */
const testTimeLimit = 60_000;

export function createBrowserTests({
  checkoutFiles,
  checkoutProjectScope,
  processRunner,
}: {
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly checkoutProjectScope: PuniProjectScopeResource;
  readonly processRunner: PuniProcessRunner;
}): PuniBrowserTestsResource {
  return {
    run(root, name) {
      const files = checkoutFiles.open(root, 'system-state');
      // `resolve` refuses a repository without a project.json at its root.
      const projects = checkoutProjectScope.list(files);
      const project = projects.find((candidate) => candidate.name === name);
      if (project === undefined) {
        throw new PuniUiProjectUnknown({
          details: { project: name, known: projects.map((candidate) => candidate.name) },
        });
      }
      const source = posix.join(project.directory, 'src');
      const tests = files
        .listVisible({ kind: 'project', project, projects })
        .filter((path) => path.startsWith(`${source}/`) && browserTestName.test(path))
        .map((path) => `./${posix.relative(project.directory, path)}`);
      if (tests.length === 0) {
        throw new PuniUiBrowserTestsAbsent({ details: { project: name, directory: source } });
      }
      return processRunner.runAttached(
        ['bun', 'test', ...tests, `--timeout=${String(testTimeLimit)}`],
        { cwd: posix.join(root, project.directory) },
      );
    },
  };
}

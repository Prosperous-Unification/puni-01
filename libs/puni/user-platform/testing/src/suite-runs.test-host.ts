import { onTestFinished } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const library = new URL('./index.ts', import.meta.url).pathname;

/**
 * Runs `text`, whose imports from 'library' are this library's, as a test file alone with
 * `bun test`, under this process's variables but for those in `variables`, and says how it ended.
 */
export async function runSuiteAlone(
  text: string,
  variables: Readonly<Record<string, string | undefined>> = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'puni-suite-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true });
  });
  const path = join(directory, 'suite.test.ts');
  await Bun.write(path, text.replaceAll("'library'", JSON.stringify(library)));
  const child = Bun.spawn([process.execPath, 'test', path], {
    cwd: directory,
    env: { ...process.env, CLAUDECODE: '0', AGENT: '0', FORCE_COLOR: '0', ...variables },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, report: stderr };
}

/** How long a leaf's test or gate may run by default, in milliseconds: half an hour. */
export const commandTimeLimit = 1_800_000;

/**
 * Runs `command` in `directory` without blocking, with `environment` alone, in a process group of
 * its own, which is killed when it outlasts `timeLimit` milliseconds; answers whether it exited 0,
 * and what it printed last.
 */
export async function runCommand(
  directory: string,
  command: readonly string[],
  environment: Readonly<Record<string, string>>,
  timeLimit: number,
): Promise<{ readonly passed: boolean; readonly output: string }> {
  const child = Bun.spawn([...command], {
    cwd: directory,
    env: environment,
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true,
  });
  const ended = { late: false };
  const timer = setTimeout(() => {
    ended.late = true;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The group ended between the limit and the kill.
    }
  }, timeLimit);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (ended.late) {
      return {
        passed: false,
        output: `${command.join(' ')} was killed after ${String(timeLimit / 1000)} s`,
      };
    }
    const output = `${stdout}\n${stderr}`.trim().split('\n').slice(-3).join(' / ');
    return { passed: code === 0, output };
  } finally {
    clearTimeout(timer);
  }
}

/** This process's environment, without the variables it does not set. */
export const ambientEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

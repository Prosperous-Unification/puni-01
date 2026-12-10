/** Launch the shell helper beside an infrastructure entry point and preserve its arguments, I/O and status. */
export async function runInfraShell(driver: string): Promise<number> {
  if (!driver.endsWith('.ts'))
    throw new Error('the infrastructure driver must be a TypeScript file');
  const helper = driver.replace(/\.ts$/u, '.bash');
  const child = Bun.spawn(['/bin/bash', helper, ...Bun.argv.slice(2)], {
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const;
  const forward = (signal: (typeof signals)[number]) => {
    child.kill(signal);
  };
  for (const signal of signals) process.on(signal, forward);
  try {
    return await child.exited;
  } finally {
    for (const signal of signals) process.off(signal, forward);
  }
}

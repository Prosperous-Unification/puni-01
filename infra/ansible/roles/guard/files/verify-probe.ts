import { createConnection, isIP } from 'node:net';

async function port(address: string, text: string): Promise<number> {
  const number = Number(text);
  if (!/^\d{1,5}$/u.test(text) || number < 1 || number > 65_535 || isIP(address) === 0) return 3;

  const outcome = await new Promise<'reached' | 'refused'>((resolve) => {
    const socket = createConnection({ host: address, port: number });
    function finish(status: 'reached' | 'refused'): void {
      clearTimeout(timer);
      socket.destroy();
      resolve(status);
    }
    const timer = setTimeout(() => {
      finish('refused');
    }, 5000);
    socket.once('connect', () => {
      finish('reached');
    });
    socket.once('error', () => {
      finish('refused');
    });
  });
  console.log(outcome);
  return 0;
}

const [, , task, ...args] = Bun.argv;
console.log('Verify: started');
try {
  if (task === 'port') {
    process.exitCode = await port(args[0] ?? '', args[1] ?? '');
  } else if (task === 'command' && args.length > 0) {
    const done = Bun.spawnSync(args, { stdout: 'inherit', stderr: 'inherit' });
    process.exitCode = done.signalCode ? 1 : done.exitCode;
  } else {
    process.exitCode = 3;
  }
} catch (error) {
  console.error(`verification probe: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 3;
}

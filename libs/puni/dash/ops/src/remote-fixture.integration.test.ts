import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';

/** Above what `bun test` gives, for the first build of the image and its start. */
const startTimeoutMs = 600_000;

async function loadFixture() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./remote-fixture.test-host');
}

/** What `argv` printed, under `environment` or this process's own. */
async function run(argv: readonly string[], environment?: Readonly<Record<string, string>>) {
  const child = Bun.spawn([...argv], {
    ...(environment === undefined ? {} : { env: environment }),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  assert.equal(await child.exited, 0, `${argv.join(' ')}: ${stderr}`);
  return stdout.trim();
}

/** What a server on this machine's `port` says before it closes; nothing when none answers. */
function greetingAt(port: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    let said = '';
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(2_000, () => socket.destroy());
    socket.on('data', (chunk: Buffer) => (said += chunk.toString()));
    socket.on('error', () => {
      resolve(undefined);
    });
    socket.on('close', () => {
      resolve(said === '' ? undefined : said.trim());
    });
  });
}

/** A port of this machine's loopback that nothing listens on now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  await new Promise((closed) => server.close(closed));
  return address.port;
}

test(
  '[p10] the temporary host answers docker over SSH and keeps its loopback private',
  async () => {
    const { startRemoteFixture } = await loadFixture();
    const fixture = await startRemoteFixture();
    const { environment, alias } = fixture;
    let forward: Bun.Subprocess | undefined;
    try {
      const idFormat = ['info', '--format', '{{.ID}}'];
      expect(
        await run(['docker', 'version', '--format', '{{.Server.Version}}'], environment),
      ).toMatch(/^\d+\.\d+/u);
      expect(await run(['docker', ...idFormat], environment)).not.toBe(
        await run(['docker', ...idFormat]),
      );

      // The fixture's Docker has no image and pulls none: the probe is its own busybox and libc.
      const probeImage = 'puni-loopback-probe:local';
      await run(['ssh', alias, `tar -C / -c bin lib | docker import - ${probeImage}`], environment);
      const token = randomUUID();
      const greeting = [
        '/bin/busybox',
        'nc',
        '-lk',
        '-p',
        '80',
        '-e',
        '/bin/busybox',
        'echo',
        token,
      ];
      const publish = ['run', '--detach', '--publish', '127.0.0.1::80', probeImage, ...greeting];
      const probe = await run(['docker', ...publish], environment);
      const published = await run(['docker', 'port', probe, '80'], environment);
      const remotePort = Number(published.split('\n')[0]?.split(':').at(-1));
      expect(
        await run(['ssh', alias, `nc -w 2 127.0.0.1 ${String(remotePort)}`], environment),
      ).toBe(token);
      expect(await greetingAt(remotePort)).not.toBe(token);

      const localPort = await freePort();
      const tunnel = `127.0.0.1:${String(localPort)}:127.0.0.1:${String(remotePort)}`;
      forward = Bun.spawn(['ssh', '-N', '-o', 'ExitOnForwardFailure=yes', '-L', tunnel, alias], {
        env: environment,
        stdout: 'ignore',
        stderr: 'ignore',
      });
      let forwarded: string | undefined;
      for (let tries = 0; tries < 40 && forwarded !== token; tries += 1) {
        await Bun.sleep(250);
        forwarded = await greetingAt(localPort);
      }
      expect(forwarded).toBe(token);
    } finally {
      forward?.kill();
      await forward?.exited;
      await fixture.remove();
    }
    const inspected = (kind: string, name: string) =>
      Bun.spawnSync(['docker', kind, 'inspect', name], { stdout: 'ignore', stderr: 'ignore' });
    expect(inspected('container', fixture.container).exitCode).not.toBe(0);
    expect(inspected('image', fixture.image).exitCode).not.toBe(0);
    expect(existsSync(fixture.directory)).toBe(false);
  },
  startTimeoutMs,
);

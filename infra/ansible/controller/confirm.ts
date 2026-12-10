import {
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fresh = [
  '-o',
  'ControlMaster=no',
  '-o',
  'ControlPath=none',
  '-o',
  'ControlPersist=no',
  '-o',
  'BatchMode=yes',
  '-o',
  'PreferredAuthentications=publickey',
  '-o',
  'ConnectTimeout=15',
  '-o',
  'ServerAliveInterval=5',
  '-o',
  'ServerAliveCountMax=3',
  ...(Bun.env['PUNI_SSH_ARGS'] ?? '').trim().split(/\s+/u).filter(Boolean),
];
const guard = '/usr/local/sbin/puni-guard';

function fileStat(path: string) {
  return statSync(path, { throwIfNoEntry: false });
}

function indented(text: string): void {
  for (const line of text.trimEnd().split('\n')) {
    if (line && !line.startsWith('debug')) console.error(`  ${line}`);
  }
}

interface ProbeResult {
  readonly failure?: string;
  readonly stderr?: string;
}

/** A checked fingerprint can select either a private key or an agent-held key by its public half. */
function indexKeys(work: string): Map<string, string> {
  const keys = new Map<string, string>();
  function add(publicKey: string, identity: string): void {
    const child = Bun.spawnSync(['ssh-keygen', '-l', '-f', publicKey]);
    if (child.exitCode !== 0) return;
    const fingerprint = child.stdout.toString().trim().split(/\s+/u)[1];
    if (fingerprint !== undefined && !keys.has(fingerprint)) keys.set(fingerprint, identity);
  }
  for (const directory of (Bun.env['PUNI_KEYS'] ?? '').split(':').filter(Boolean)) {
    if (!fileStat(directory)?.isDirectory()) continue;
    for (const name of readdirSync(directory).sort()) {
      if (!name.endsWith('.pub') || name.startsWith('.')) continue;
      const pub = join(directory, name);
      const identity = pub.slice(0, -'.pub'.length);
      if (fileStat(pub)?.isFile() && fileStat(identity)?.isFile()) add(pub, identity);
    }
  }
  const agent = Bun.env['SSH_AUTH_SOCK'];
  if (agent && fileStat(agent)?.isSocket()) {
    const child = Bun.spawnSync(['ssh-add', '-L']);
    if (child.exitCode === 0) {
      for (const [index, key] of child.stdout.toString().trim().split('\n').entries()) {
        const pub = join(work, `agent-${String(index)}.pub`);
        writeFileSync(pub, `${key}\n`, { mode: 0o600 });
        add(pub, pub);
      }
    }
  }
  return keys;
}

interface SshResponse {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function ssh(args: string[], timeout: number, env?: NodeJS.ProcessEnv): Promise<SshResponse> {
  const child = Bun.spawn(['ssh', ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout,
    ...(env === undefined ? {} : { env }),
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

/** A forward counts only when the destination presents its own pinned host key. */
async function forward(target: string, key: string, host: string): Promise<ProbeResult> {
  const match = /^(.+):([0-9]+)$/u.exec(target);
  const address = match?.[1]?.replace(/^\[|\]$/gu, '');
  const port = match?.[2];
  if (!address || address.startsWith('-') || !port)
    return { failure: `invalid forward target ${target}` };
  const known = Bun.env['PUNI_JUMP_KNOWN_HOSTS'];
  const lookup = port === '22' ? address : `[${address}]:${port}`;
  if (!known || Bun.spawnSync(['ssh-keygen', '-F', lookup, '-f', known]).exitCode !== 0) {
    return {
      failure: `no host key is known for ${target} (PUNI_JUMP_KNOWN_HOSTS: ${known || 'none'}), so the forward to it cannot be checked`,
    };
  }
  // OpenSSH's ProxyCommand launches a fixed Bun entry point. Probe arguments stay in its environment.
  const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  const proxy = `${quote(process.execPath)} ${quote(import.meta.path)} --forward`;
  const endpoint = address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`;
  const reply = await ssh(
    [
      '-v',
      '-F',
      '/dev/null',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      `UserKnownHostsFile=${known}`,
      '-o',
      'GlobalKnownHostsFile=/dev/null',
      '-o',
      'UpdateHostKeys=no',
      '-o',
      'CheckHostIP=no',
      '-o',
      'IdentityAgent=none',
      '-o',
      'PreferredAuthentications=none',
      '-o',
      `ProxyCommand=${proxy}`,
      '-p',
      port,
      '-l',
      'puni-forward-probe',
      address,
      'true',
    ],
    30_000,
    {
      ...process.env,
      PUNI_CONFIRM_FORWARD: JSON.stringify([
        '-o',
        'IdentitiesOnly=yes',
        '-i',
        key,
        '-l',
        'jump',
        '-W',
        endpoint,
        host,
      ]),
    },
  );
  // A refused jump login alone cannot satisfy the pinned destination host key test.
  const pinned = /^debug1: Host '.*' is known and matches the .* host key\./mu.test(reply.stderr);
  if (pinned && (reply.code === 0 || /Permission denied/u.test(reply.stderr))) return {};
  return {
    failure: `the jump user's forward to ${target} did not reach the SSH server with its known host key`,
    stderr: reply.stderr,
  };
}

async function probe(path: string, keys: Map<string, string>, host: string): Promise<ProbeResult> {
  const [kind, target = '', ...fingerprints] = path.split(/\s+/u);
  if (kind !== 'login' && kind !== 'jump')
    return { failure: `a login of a kind this program does not know: ${kind ?? '(missing)'}` };
  if (fingerprints.length === 0) {
    return {
      failure:
        kind === 'login'
          ? `${target} has no key on the node to log in by`
          : `the jump user has no key on the node to forward to ${target} by`,
    };
  }
  const key = fingerprints.map((fingerprint) => keys.get(fingerprint)).find(Boolean);
  if (!key) {
    return {
      failure:
        kind === 'login'
          ? `no key of ${target}'s (${fingerprints.join(' ')}) is held here, so their login cannot be made`
          : `no key of the jump user's (${fingerprints.join(' ')}) is held here, so the forward to ${target} cannot be made`,
    };
  }
  if (kind === 'jump') return forward(target, key, host);
  const reply = await ssh(
    [...fresh, '-o', 'IdentitiesOnly=yes', '-i', key, '-l', target, host, 'true'],
    30_000,
  );
  return reply.code === 0
    ? {}
    : { failure: `a fresh login as ${target} by their key failed`, stderr: reply.stderr };
}

/** Guard sends line-delimited responses and keeps the root SSH session open until our verdict. */
function readLines(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  async function next(): Promise<string | undefined> {
    while (!buffered.includes('\n')) {
      const chunk = await reader.read();
      if (chunk.done) return undefined;
      buffered += decoder.decode(chunk.value, { stream: true });
    }
    const newline = buffered.indexOf('\n');
    const line = buffered.slice(0, newline);
    buffered = buffered.slice(newline + 1);
    return line;
  }
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        next(),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            resolve(undefined);
          }, 150_000);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

function answer(message: string, status = 0): number {
  console.log(message);
  return status;
}

const notConfirmed = (message: string) => answer(`not confirmed: ${message}`, 1);

async function revert(host: string, id: string): Promise<number> {
  const reply = await ssh([...fresh, '-l', 'root', host, guard, 'revert', id], 900_000);
  const last = reply.stdout.trimEnd().split('\n').at(-1) ?? '';
  if (last === `reverted ${id}`)
    return answer(`reverted ${id}: the node put back what the play changed`);
  if (last === 'nothing to revert' || last.startsWith('the change waiting is ')) {
    return answer(`nothing of ${id} to revert: ${last}`);
  }
  indented(reply.stderr);
  return answer(
    `not reverted: the node answered '${last || 'nothing'}'; its timer reverts the change ${id}`,
    1,
  );
}

async function confirm(host: string, id: string, work: string): Promise<number> {
  const keys = indexKeys(work);
  const verdict = join(work, 'verdict');
  const fifo = Bun.spawnSync(['mkfifo', '-m', '600', verdict], { stderr: 'inherit' });
  if (fifo.exitCode !== 0) throw new Error(`mkfifo exited ${String(fifo.exitCode)}`);
  const writer = openSync(verdict, 'r+');
  try {
    return await confirmOverSsh(host, id, keys, verdict, writer);
  } finally {
    closeSync(writer);
  }
}

async function confirmOverSsh(
  host: string,
  id: string,
  keys: Map<string, string>,
  verdict: string,
  writer: number,
): Promise<number> {
  const reader = openSync(verdict, 'r');
  const child = (() => {
    try {
      return Bun.spawn(['ssh', ...fresh, '-l', 'root', host, guard, 'confirm', id], {
        stdin: reader,
        stdout: 'pipe',
        stderr: 'pipe',
      });
    } finally {
      closeSync(reader);
    }
  })();
  const line = readLines(child.stdout);
  const errors = new Response(child.stderr).text();
  try {
    const first = await line();
    if (first === undefined) {
      child.kill();
      indented(await errors);
      return notConfirmed(`a fresh login as root to ${host} failed, or puni-guard did not answer`);
    }
    if (first === 'unchanged')
      return answer('nothing to confirm: the play changed neither SSH nor the firewall');
    if (first === `confirmed ${id}`) return answer(`confirmed ${id} already`);
    if (first === `unknown ${id}`) return answer(`${host} knows no change ${id}`, 3);
    if (first === `unfinished ${id}`) {
      return notConfirmed(
        `the change ${id} was not whole when its operation stopped, so the node reverted it (${(await line()) ?? 'no answer'})`,
      );
    }
    if (['reverted', 'expired', 'reverting'].some((status) => first === `${status} ${id}`)) {
      return notConfirmed(
        `the change ${id} was reverted before it was confirmed (${first.split(' ')[0] ?? ''})`,
      );
    }
    if (first !== `pending ${id}`) return notConfirmed(`puni-guard answered: ${first}`);

    const paths: string[] = [];
    for (let next = await line(); next !== 'ready'; next = await line()) {
      if (next === undefined)
        return notConfirmed('puni-guard stopped before it listed the logins to make');
      if (!next.startsWith('path ')) return notConfirmed(`puni-guard answered: ${next}`);
      paths.push(next.slice('path '.length));
    }
    const login = Bun.env['PUNI_LOGIN_HOST'] || host;
    const results = await Promise.allSettled(paths.map((path) => probe(path, keys, login)));
    const failures = results.flatMap((settlement, index) => {
      if (settlement.status === 'rejected') {
        const path = paths[index]?.split(' SHA256:')[0] ?? '';
        return [`the probe of '${path}' ended without a verdict`];
      }
      if (!settlement.value.failure) return [];
      if (settlement.value.stderr) indented(settlement.value.stderr);
      return [settlement.value.failure];
    });

    const broken = failures.join('; ');
    writeSync(writer, `${broken ? 'revert' : 'confirm'} ${id}\n`);
    const last = await line();
    if (broken) {
      return notConfirmed(
        last === `reverted ${id}`
          ? `${broken} after the change, so the node reverted it`
          : `${broken} after the change, and the node's revert did not finish (${last ?? 'no answer'}); its timer tries again`,
      );
    }
    if (last === undefined)
      return notConfirmed(`the node did not say it kept the change ${id}; its timer reverts it`);
    if (last !== `confirmed ${id}`) return notConfirmed(`puni-guard answered: ${last}`);
    const others =
      paths.length === 0 ? '' : ` and ${String(paths.length)} other login(s) and forward(s)`;
    return answer(`confirmed ${id}: a fresh login as root${others} worked`);
  } finally {
    child.kill();
    await child.exited;
    await errors;
  }
}

async function main(args: string[]): Promise<number> {
  if (args[0] === '--forward') {
    const encoded = Bun.env['PUNI_CONFIRM_FORWARD'];
    const forwarded: unknown = encoded === undefined ? undefined : JSON.parse(encoded);
    if (
      !Array.isArray(forwarded) ||
      !forwarded.every((arg): arg is string => typeof arg === 'string')
    ) {
      throw new Error('missing proxy arguments');
    }
    return Bun.spawn(['ssh', ...fresh, ...forwarded], {
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'ignore',
    }).exited;
  }
  const reversing = args[0] === '--revert';
  const [host, id, ...extra] = reversing ? args.slice(1) : args;
  if (
    !host ||
    host.startsWith('-') ||
    !id ||
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/u.test(id) ||
    extra.length !== 0
  ) {
    console.error('usage: bun confirm.ts [--revert] HOST CHANGE_ID');
    return 2;
  }
  if (reversing) return revert(host, id);
  const work = mkdtempSync(join(tmpdir(), 'puni-confirm-'));
  try {
    return await confirm(host, id, work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  process.exitCode = await main(Bun.argv.slice(2));
} catch (error) {
  process.exitCode = notConfirmed(error instanceof Error ? error.message : String(error));
}

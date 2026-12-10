import { rmSync } from 'node:fs';

function run(argv: string[]): void {
  const command = Bun.spawnSync(argv, { stdout: 'inherit', stderr: 'inherit' });
  if (command.exitCode !== 0) {
    throw new Error(`${argv[0] ?? '(missing command)'} exited ${String(command.exitCode)}`);
  }
}

/** Install the controller's tools as root. Verify the installed image as its own user. */
function configure(mode: string): void {
  if (mode === 'verify') {
    run(['ansible-doc', '--type', 'callback', 'community.general.opentelemetry']);
    run(['python', '-c', 'import opentelemetry.exporter.otlp.proto.grpc.trace_exporter']);
    run(['ansible-doc', '--type', 'module', 'ansible.posix.sysctl']);
    run(['ansible-lint', '--version']);
    return;
  }
  if (mode !== 'install') throw new Error(`unknown controller build task ${mode}`);
  run(['apt-get', 'update']);
  run(['apt-get', 'install', '--yes', '--no-install-recommends', 'openssh-client', 'git']);
  rmSync('/var/lib/apt/lists', { recursive: true, force: true });
  run([
    'python',
    '-m',
    'pip',
    'install',
    '--no-cache-dir',
    '--require-hashes',
    '--requirement',
    '/tmp/requirements.txt',
  ]);
  run([
    'ansible-galaxy',
    'collection',
    'install',
    '--no-cache',
    '--collections-path',
    '/usr/share/ansible/collections',
    '--requirements-file',
    '/tmp/collections.yml',
  ]);
  rmSync('/tmp/requirements.txt');
  rmSync('/tmp/collections.yml');
  rmSync('/root/.ansible', { recursive: true, force: true });
  run(['useradd', '--create-home', '--uid', '1000', 'controller']);
}

try {
  configure(Bun.argv[2] ?? 'install');
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

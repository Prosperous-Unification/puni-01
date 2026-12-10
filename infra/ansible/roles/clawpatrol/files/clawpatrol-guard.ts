import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Verify the approved Clawpatrol binary and the prerequisites the proxy's preflight owns. */
function guard(): number {
  const approved = '/etc/clawpatrol/approved.sha256';
  const roots = '/etc/clawpatrol/upstream-roots.pem';
  const binary = '/usr/local/bin/clawpatrol';
  const modes = '/usr/local/sbin/puni-agent-proxy';
  const expected = readFileSync(approved, 'utf8').trimEnd();
  if (!expected)
    throw new Error(`no approved build in ${approved}; the owner's fork must be approved first`);
  const actual = createHash('sha256').update(readFileSync(binary)).digest('hex');
  if (actual !== expected) throw new Error(`${binary} is ${actual}, not the approved build`);
  if (readFileSync(roots).length === 0) throw new Error(`no upstream roots in ${roots}`);
  const preflight = Bun.spawnSync([modes, 'preflight'], { stdout: 2, stderr: 'inherit' });
  return preflight.signalCode ? 1 : preflight.exitCode;
}

try {
  process.exitCode = guard();
} catch (error) {
  console.error(`clawpatrol: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

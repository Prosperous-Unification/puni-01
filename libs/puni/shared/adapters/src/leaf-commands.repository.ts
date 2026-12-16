import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { corj, errnoOf } from '@puni-monorepo/shared-failures';
import { checkedEnvironment } from './agent-processes.repository';
import { hostStateDirectory } from './round-slots.repository';

/** In milliseconds. */
export const commandTimeLimit = 1_800_000;

// A cut inside a credential could leave its value readable. Drop an oversized line whole.
async function* gateLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let pending = '';
  const decoder = new TextDecoder();
  let isOversized = false;
  for await (const chunk of stream) {
    const parts = decoder.decode(chunk, { stream: true }).split('\n');
    for (const [index, part] of parts.entries()) {
      if (pending.length + part.length > 16_384) isOversized = true;
      if (!isOversized) pending += part;
      if (index < parts.length - 1) {
        yield isOversized ? '[oversized line withheld]' : pending;
        pending = '';
        isOversized = false;
      }
    }
  }
  pending += decoder.decode();
  if (isOversized || pending) yield isOversized ? '[oversized line withheld]' : pending;
}

const phaseMarker = 'gate: starting ';
const diagnosticPattern =
  /(?:; fix: |\berror(?:\s+TS\d+|:|\s{2,})|\b(?:AssertionError|TypeError|SyntaxError|ReferenceError)\b|^\s*(?:Expected\b|Received:|\(fail\)|FAIL\s|[✗✖])|\b(?:not found|is missing)\b)/iu;

function isDiagnostic(line: string): boolean {
  // Bun prints numbered source excerpts, including assertions and literal error messages.
  return (
    !/^(?:[>$] |\d+ \||\(pass\)|Warning: command |error: script .* exited)/u.test(line) &&
    diagnosticPattern.test(line)
  );
}

async function captureGate(stream: ReadableStream<Uint8Array>, path: string) {
  const fd = openSync(path, 'wx', 0o600);
  let offset = 0;
  let phase = 'gate setup';
  let start = 0;
  let summary: number | undefined;
  let lastLine = '';
  let hasDanglingCredential = false;
  try {
    for await (const raw of gateLines(stream)) {
      const plain = stripVTControlCharacters(raw).trimEnd();
      const line = hasDanglingCredential && plain.trim() ? '[redacted]' : corj.scrubText(plain);
      if (plain.trim())
        hasDanglingCredential =
          /(?:password|passwd|token|secret|api[_-]?key)["']?\s*[=:]\s*$|\bbearer\s*$/iu.test(plain);
      writeFileSync(fd, line + '\n');
      offset += Buffer.byteLength(line) + 1;
      const value = line.trim();
      if (value.startsWith(phaseMarker) || /^NX\s+Successfully ran\b/iu.test(value)) {
        if (value.startsWith(phaseMarker)) phase = value.slice(phaseMarker.length);
        // A phase can invoke Nx again for the same task after a successful run.
        start = offset;
        summary = undefined;
        lastLine = '';
      } else if (value === 'Failed tasks:') {
        summary = offset;
      } else if (
        summary === undefined &&
        value &&
        !/^(?:fix:|Fix the work|gate:|\$ |error: script .* exited)/u.test(value)
      ) {
        lastLine = value;
      }
    }
  } finally {
    closeSync(fd);
  }
  return { phase, start, summary, lastLine };
}

// Read only the failed phase. Static Nx output groups a task's body under its header.
// An explicit task prefix belongs to its emitter even inside another task's group.
async function taskCause(file: Blob, task?: string) {
  let group = '';
  let assertion: { position: number; message: string; emitter: string } | undefined;
  let position = 0;
  for await (const line of gateLines(file.stream())) {
    position++;
    const value = line.trim();
    const header = /^(?:::group::.*?\s)?[>] nx run (\S+)/u.exec(value);
    if (header?.[1]) {
      group = header[1].replaceAll('"', '');
      continue;
    }
    if (value === '::endgroup::') {
      group = '';
      continue;
    }
    const prefix = /^([\w@./-]+:[a-zA-Z_][\w.:-]*):\s+(.*)$/u.exec(value);
    const emitter = prefix?.[1] ?? group;
    const message = prefix?.[2] ?? value;
    if ((task !== undefined && emitter !== task) || !message) continue;
    const attributed = emitter ? emitter + ': ' + message : message;
    if (assertion) {
      if (emitter !== assertion.emitter) continue;
      if (message.startsWith('Expected') && !assertion.message.includes(' / ')) {
        assertion.message += ' / ' + message;
        continue;
      }
      if (/^Received:/u.test(message)) assertion.message += ' / ' + message;
      return assertion;
    }
    if (isDiagnostic(message)) {
      if (!/^error: expect\(/u.test(message)) return { position, message: attributed };
      assertion = { position, message: attributed, emitter };
    }
  }
  return assertion;
}

async function gateFailure(path: string, captured: Awaited<ReturnType<typeof captureGate>>) {
  const { phase, start, summary, lastLine } = captured;
  const log = Bun.file(path);
  const body = log.slice(start, summary);
  if (summary === undefined) {
    const diagnostic = await taskCause(body);
    return [phase, diagnostic?.message ?? lastLine].filter(Boolean).join(': ');
  }
  let firstTask: string | undefined;
  let firstCause: { position: number; message: string } | undefined;
  for await (const line of gateLines(log.slice(summary).stream())) {
    if (!line.trim()) continue;
    const task = /^\s*- (\S+:\S+)\s*$/u.exec(line)?.[1];
    if (!task) break;
    firstTask ??= task;
    const found = await taskCause(body, task);
    if (found && (!firstCause || found.position < firstCause.position)) {
      firstCause = found;
    }
  }
  return [phase, firstCause?.message ?? firstTask ?? lastLine].filter(Boolean).join(': ');
}

/**
 * Runs a checked command with a process-group deadline. Gate callers opt into a private,
 * scrubbed log in host state. One pipe preserves the order of phase markers, task output and
 * the failed-task list across stdout and stderr. Failure references survive checkout removal.
 * Re-reading the failed phase for each failed task bounds memory independently of output size.
 * Other commands keep their three-line stdout/stderr tail.
 */
export async function runCommand(
  directory: string,
  command: readonly string[],
  environment: Readonly<Record<string, string>>,
  timeLimit: number,
  options?: { readonly capture: 'gate' },
): Promise<{ readonly passed: boolean; readonly output: string }> {
  const capturesGate = options?.capture === 'gate' && command.length > 0;
  const child = Bun.spawn(
    capturesGate ? ['sh', '-c', 'exec "$@" 2>&1', 'gate', ...command] : [...command],
    {
      cwd: directory,
      env: capturesGate
        ? {
            ...environment,
            PUNI_GATE_CAPTURE: '1',
            NX_STREAM_OUTPUT: 'false',
            NX_TUI: 'false',
            NX_DEFAULT_OUTPUT_STYLE: 'static-failures-only',
          }
        : environment,
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    },
  );
  const ended = { late: false };
  const killCommand = () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (cause) {
      // The group ended between the limit and the kill.
      if (errnoOf(cause) !== 'ESRCH') throw cause;
    }
  };
  const timer = setTimeout(() => {
    ended.late = true;
    killCommand();
  }, timeLimit);
  try {
    if (capturesGate) {
      const logs = resolve(hostStateDirectory(process.env), 'gate-logs');
      mkdirSync(logs, { recursive: true, mode: 0o700 });
      const path = resolve(logs, crypto.randomUUID() + '.log');
      const [captured, code] = await Promise.all([captureGate(child.stdout, path), child.exited]);
      clearTimeout(timer);
      if (code === 0 && !ended.late) {
        rmSync(path);
        return { passed: true, output: '' };
      }
      const reason = ended.late
        ? captured.phase + ' was killed after ' + String(timeLimit / 1000) + ' s'
        : await gateFailure(path, captured);
      return { passed: false, output: reason + '\nGate log: ' + path };
    }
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
    const output = corj.scrubText(`${stdout}\n${stderr}`.trim().split('\n').slice(-3).join(' / '));
    return { passed: code === 0, output };
  } catch (cause) {
    killCommand();
    await child.exited;
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}

export function runGate(
  directory: string,
  command: readonly string[],
  {
    timeLimit = commandTimeLimit,
    environment = checkedEnvironment(ambientEnvironment()),
  }: {
    readonly timeLimit?: number;
    readonly environment?: Readonly<Record<string, string>>;
  },
) {
  return runCommand(directory, command, environment, timeLimit, { capture: 'gate' });
}

export const ambientEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

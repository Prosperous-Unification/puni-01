import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { corj, errnoOf } from '@puni-monorepo/shared-failures';
import { checkedEnvironment } from './agent-processes.repository';
import { hostStateDirectory } from './round-slots.repository';

/** In milliseconds. */
export const commandTimeLimit = 1_800_000;

const lineLimit = 16_384;
const privateKeyBoundary = /-----(BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/gu;

// A cut inside a credential could leave its value readable. Drop an oversized line whole.
async function* gateLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let pending = '';
  const decoder = new TextDecoder();
  let withheldLine: string | undefined;
  for await (const chunk of stream) {
    const parts = decoder.decode(chunk, { stream: true }).split('\n');
    for (const [index, part] of parts.entries()) {
      const joined = pending + part;
      if (withheldLine !== undefined || joined.length > lineLimit) {
        // Even a discarded line can open or close a block. Keep enough overlap
        // for a delimiter split between reads, never the oversized line itself.
        withheldLine ??= '[oversized line withheld]';
        for (const boundary of stripVTControlCharacters(joined).matchAll(privateKeyBoundary)) {
          withheldLine = boundary[0];
        }
        pending = joined.slice(-lineLimit);
      } else {
        pending = joined;
      }
      if (index < parts.length - 1) {
        yield withheldLine ?? pending;
        pending = '';
        withheldLine = undefined;
      }
    }
  }
  pending += decoder.decode();
  if (withheldLine !== undefined || pending) yield withheldLine ?? pending;
}

const phaseMarker = 'gate: starting ';
const diagnosticPattern =
  /(?:; fix: |\berror(?:\s+TS\d+|:|\s{2,})|\b(?:AssertionError|TypeError|SyntaxError|ReferenceError)\b|^\s*(?:Expected:|Received:|\(fail\)|FAIL\s|✖)|\b(?:not found|is missing)\b)/iu;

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
  let cause: string | undefined;
  let lastLine = '';
  let hasDanglingCredential = false;
  let isInsidePrivateKey = false;
  try {
    for await (const raw of gateLines(stream)) {
      const plain = stripVTControlCharacters(raw).trimEnd();
      let containsPrivateKey = isInsidePrivateKey;
      for (const boundary of plain.matchAll(privateKeyBoundary)) {
        containsPrivateKey = true;
        isInsidePrivateKey = boundary[1] === 'BEGIN';
      }
      const line =
        containsPrivateKey || (hasDanglingCredential && plain.trim())
          ? '[redacted]'
          : corj.scrubText(plain);
      if (plain.trim())
        hasDanglingCredential =
          /(?:password|passwd|token|secret|api[_-]?key)["']?\s*[=:]\s*$|\bbearer\s*$/iu.test(plain);
      writeFileSync(fd, line + '\n');
      offset += Buffer.byteLength(line) + 1;
      const value = line.trim();
      if (value.startsWith(phaseMarker)) {
        phase = value.slice(phaseMarker.length);
        start = offset;
        summary = undefined;
        cause = undefined;
        lastLine = '';
      } else if (value === 'Failed tasks:') {
        summary = offset;
      } else if (
        summary === undefined &&
        value &&
        !/^(?:fix:|Fix the work|gate:|\$ |error: script .* exited)/u.test(value)
      ) {
        if (isDiagnostic(value)) cause ??= value;
        lastLine = value;
      }
    }
  } finally {
    closeSync(fd);
  }
  return { phase, start, summary, cause: cause ?? lastLine };
}

// Read only the failed phase. Static Nx output groups a task's body under its header.
// An explicit task prefix belongs to its emitter even inside another task's group.
async function taskCause(file: Bun.BunFile, task: string) {
  let group = '';
  let assertion: { position: number; message: string } | undefined;
  let position = 0;
  for await (const line of gateLines(file.stream())) {
    position++;
    const value = line.trim();
    const header = /^(?:::group::.*?\s)?[>] nx run (\S+)/u.exec(value);
    if (header?.[1]) group = header[1].replaceAll('"', '');
    const prefix = /^([\w@./-]+:[a-zA-Z_][\w.:-]*):\s+(.*)$/u.exec(value);
    const emitter = prefix?.[1] ?? group;
    const message = prefix?.[2] ?? value;
    if (emitter !== task || !message) continue;
    if (assertion) {
      if (message.startsWith('Expected') && !assertion.message.includes(' / ')) {
        assertion.message += ' / ' + message;
        continue;
      }
      if (/^Received:/u.test(message)) assertion.message += ' / ' + message;
      return assertion;
    }
    if (isDiagnostic(message)) {
      if (!/^error: expect\(/u.test(message)) return { position, message };
      assertion = { position, message };
    }
  }
  return assertion;
}

async function gateFailure(path: string, captured: Awaited<ReturnType<typeof captureGate>>) {
  const { phase, start, summary, cause } = captured;
  let firstTask: string | undefined;
  let firstCause: { position: number; message: string } | undefined;
  if (summary !== undefined) {
    const log = Bun.file(path);
    for await (const line of gateLines(log.slice(summary).stream())) {
      if (!line.trim()) continue;
      const task = /^\s*- (\S+:\S+)\s*$/u.exec(line)?.[1];
      if (!task) break;
      firstTask ??= task;
      const found = await taskCause(log.slice(start, summary), task);
      if (found && (!firstCause || found.position < firstCause.position)) {
        firstCause = { ...found, message: task + ': ' + found.message };
      }
    }
  }
  return [phase, firstCause?.message ?? firstTask ?? cause].filter(Boolean).join(': ');
}

/**
 * Runs a checked command with a process-group deadline. Gate callers opt into a private,
 * scrubbed log in host state. One pipe preserves the order of phase markers, task output and
 * the failed-task list across stdout and stderr. Failure references survive checkout removal.
 * Private-key bodies stay withheld through the closing delimiter or end of stream, even
 * across reads. Only scrubbed lines reach the failure report. Successful gates remove the log.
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

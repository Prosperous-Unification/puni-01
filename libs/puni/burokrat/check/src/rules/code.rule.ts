import { posix } from 'node:path';
import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { parseDocument } from 'yaml';
import type { PuniRepositoryRule, PuniRuleReading } from '../finding';

function isProductionCode(path: string): boolean {
  return path.endsWith('.ts') && !/\.test(-host)?\.ts$/u.test(path);
}

/** A comment directly on the first declaration is its JSDoc, not a header. */
export function opensWithHeader(text: string): boolean {
  const lines = text.replace(/^\uFEFF/u, '').split('\n');
  let index = lines[0]?.startsWith('#!') === true ? 1 : 0;
  const first = lines[index]?.trimStart() ?? '';
  if (first.startsWith('//')) {
    while (lines[index]?.trimStart().startsWith('//') === true) index += 1;
  } else if (first.startsWith('/*')) {
    while (index < lines.length && lines[index]?.includes('*/') !== true) index += 1;
    index += 1;
  } else {
    return false;
  }
  const next = lines[index]?.trim() ?? '';
  return next === '' || /^import\b/u.test(next);
}

export const forbidFileHeaders: PuniRepositoryRule = {
  id: 'code.header',
  since: 1,
  remedy: 'delete the header comment; say what a symbol does in JSDoc on it',
  judge({ files, scope }) {
    return files
      .listVisible(scope)
      .filter(isProductionCode)
      .filter((path) => opensWithHeader(files.readText(path)))
      .map((path) => ({ path, message: 'opens with a header comment' }));
  },
};

const shellExtension = /\.(?:sh|bash|dash|ash|zsh|ksh|fish|csh|tcsh|ps1|cmd|bat)$/iu;
const shellInterpreter = /^(?:sh|bash|dash|ash|zsh|ksh|fish|csh|tcsh|busybox|pwsh|powershell)$/u;
const javascriptInterpreter = /^(?:bun|node|nodejs|deno|tsx|ts-node)(?:\.exe)?$/u;
const otherScriptInterpreter = /^(?:python(?:[\d.]+)?|ruby|perl|php|lua)$/u;
const typescriptExtension = /\.(?:ts|tsx|mts|cts)$/u;
const javascriptExtension = /\.(?:jsx?|mjs|cjs)$/u;
const otherScriptExtension = /\.(?:py|rb|pl|php|lua)$/u;

interface LaunchCommand {
  readonly location: string;
  readonly command: string;
}

function configuredCommands(value: unknown, keys: readonly string[], at: string): LaunchCommand[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      configuredCommands(entry, keys, `${at}[${String(index)}]`),
    );
  }
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, entry]) => {
    const location = at === '' ? key : `${at}.${key}`;
    if (keys.includes(key) && typeof entry === 'string') return [{ location, command: entry }];
    if (key === 'commands' && keys.includes(key) && Array.isArray(entry)) {
      return entry.flatMap((command, index) =>
        typeof command === 'string'
          ? [{ location: `${location}[${String(index)}]`, command }]
          : configuredCommands(command, keys, `${location}[${String(index)}]`),
      );
    }
    return configuredCommands(entry, keys, location);
  });
}

function launchCommands(path: string, content: string): LaunchCommand[] {
  const name = path.split('/').at(-1);
  if (name === 'package.json' || name === 'project.json' || name === 'nx.json') {
    const parsed = parseJson(content);
    if ('problem' in parsed || !isRecord(parsed.value)) return [];
    if (name !== 'package.json')
      return configuredCommands(parsed.value, ['command', 'commands'], '');
    const scripts = parsed.value['scripts'];
    return isRecord(scripts)
      ? Object.entries(scripts).flatMap(([key, command]) =>
          typeof command === 'string' ? [{ location: `scripts.${key}`, command }] : [],
        )
      : [];
  }
  if (
    /^\.github\/(?:workflows\/.*|actions\/.*\/action)\.ya?ml$/u.test(path) ||
    name === 'lefthook.yml'
  ) {
    const document = parseDocument(content);
    if (document.errors.length !== 0) return [];
    return configuredCommands(document.toJS(), ['run', 'shell'], '');
  }
  if (/\.service(?:\.j2)?$/u.test(path) || /^infra\/ansible\/.*\.ya?ml$/u.test(path)) {
    return [...content.matchAll(/^\s*(Exec(?:Start|Stop|Reload)\w*)=(.+)$/gmu)].map(
      ([, key = '', command = '']) => ({
        location: key,
        command: command.replace(/^[-+!:@]+/u, ''),
      }),
    );
  }
  return [];
}

function badLaunch(command: string): string | undefined {
  const source = command.trim().replace(/\$\{\{[^\n]*?\}\}/gu, ' expression ');
  if (source.includes('\n')) return 'contains a multi-line program';
  const words = source.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/gu) ?? [];
  const syntax = source.replace(/'[^']*'|"(?:\\.|[^"\\])*"/gu, (quoted) =>
    quoted.startsWith('"') && /[$`]/u.test(quoted) ? '$' : '',
  );
  if (/[;&|<>`$]/u.test(syntax)) return 'contains shell syntax';
  return badExecutable(words.map((word) => word.replace(/["']/gu, '')));
}

function badExecutable(args: readonly string[]): string | undefined {
  const executable = args.findIndex(
    (word) =>
      !/^\w+=/u.test(word) &&
      !['env', 'exec', 'command'].includes(word.split('/').at(-1) ?? '') &&
      !word.startsWith('-'),
  );
  const tool = args[executable]?.split('/').at(-1) ?? '';
  const arguments_ = args.slice(executable + 1);
  if (shellInterpreter.test(tool) || shellExtension.test(tool))
    return `runs the shell command ${tool}`;
  if (javascriptInterpreter.test(tool) && tool !== 'bun') return `uses ${tool} instead of Bun`;
  if (
    /^(?:npx|npm|pnpm|yarn)$/u.test(tool) &&
    (tool === 'npx' || /^(?:run|run-script|start|exec|dlx)$/u.test(arguments_[0] ?? ''))
  ) {
    return `runs a package script with ${tool} instead of Bun`;
  }
  if (
    otherScriptInterpreter.test(tool) &&
    arguments_.some((word) => otherScriptExtension.test(word))
  ) {
    return `runs a script with ${tool} instead of Bun`;
  }
  if (tool === 'bun' || tool === 'bunx') return badBunLaunch(tool, arguments_);
  if (
    [typescriptExtension, javascriptExtension, otherScriptExtension].some((extension) =>
      extension.test(tool),
    )
  ) {
    return 'runs an entry point without Bun';
  }
  return undefined;
}

function badBunLaunch(tool: string, args: readonly string[]): string | undefined {
  const isWord = (word: string, index: number) =>
    !word.startsWith('-') &&
    !['--cwd', '--config', '--env-file', '--preload', '--conditions'].includes(
      args[index - 1] ?? '',
    );
  const command = args.findIndex(isWord);
  if (
    tool === 'bun' &&
    args
      .slice(0, command < 0 ? args.length : command)
      .some((word) => /^(?:-e|--eval|-p|--print)(?:=|$)/u.test(word))
  ) {
    return 'runs inline code';
  }
  const words = args.filter(isWord);
  const first = words[0];
  const entry = first === 'run' || first === 'x' || first === 'exec' ? words[1] : first;
  if (entry === undefined) return undefined;
  if (shellExtension.test(entry)) return 'launches a shell helper without its TypeScript driver';
  if (javascriptExtension.test(entry) || otherScriptExtension.test(entry))
    return 'runs a non-TypeScript entry point';
  if (tool === 'bunx' || first === 'x' || first === 'exec') {
    const interpreter = entry.split('/').at(-1) ?? '';
    if (shellInterpreter.test(interpreter)) return `runs the shell command ${interpreter}`;
    if (javascriptInterpreter.test(interpreter) || otherScriptInterpreter.test(interpreter))
      return `uses ${interpreter} instead of Bun`;
  }
  return undefined;
}

function deploymentProblems(path: string, content: string): string[] {
  if (/(?:^|\/)(?:Dockerfile|Containerfile)(?:\.[\w-]+)?$/u.test(path)) {
    const logicalLines = content.replace(/\\\r?\n/gu, '');
    return [...logicalLines.matchAll(/^\s*(RUN|CMD|ENTRYPOINT|SHELL)\s+(.+)$/gimu)].flatMap(
      ([, directive = '', argumentsText = '']) => {
        const command = directive.toUpperCase();
        const argv = parseJson(argumentsText.replace(/^(?:--[^\s]+\s+)*/u, ''));
        const values = 'problem' in argv ? undefined : argv.value;
        if (
          !Array.isArray(values) ||
          !values.every((value): value is string => typeof value === 'string')
        ) {
          return [`${command} uses the shell form`];
        }
        const problem = badExecutable(values);
        return problem === undefined ? [] : [`${command} ${problem}`];
      },
    );
  }
  if (!/^infra\/ansible\/(?:playbooks\/|roles\/.*\/(?:tasks|handlers)\/).*\.ya?ml$/u.test(path))
    return [];
  const document = parseDocument(content);
  if (document.errors.length !== 0) return [];
  const modules = ['shell', 'raw', 'script'];
  const qualified = modules.flatMap((name) => [
    `ansible.builtin.${name}`,
    `ansible.legacy.${name}`,
  ]);
  function commandProblem(value: unknown): string | undefined {
    const argv = isRecord(value) ? value['argv'] : undefined;
    if (Array.isArray(argv) && argv.every((arg): arg is string => typeof arg === 'string')) {
      return badExecutable(argv);
    }
    const cmd = isRecord(value) ? value['cmd'] : value;
    return typeof cmd === 'string' ? badExecutable(cmd.trim().split(/\s+/u)) : undefined;
  }
  function taskProblems(value: unknown): string[] {
    if (Array.isArray(value)) {
      return value.flatMap((task) => {
        if (!isRecord(task)) return taskProblems(task);
        const here = Object.entries(task).flatMap(([key, entry]) => {
          if (modules.includes(key) || qualified.includes(key))
            return [`${key} runs a shell program`];
          if (/^(?:ansible\.(?:builtin|legacy)\.)?command$/u.test(key)) {
            const problem = commandProblem(entry);
            return problem === undefined ? [] : [`${key} ${problem}`];
          }
          return [];
        });
        return [...here, ...taskProblems(task)];
      });
    }
    if (!isRecord(value)) return [];
    return Object.values(value).flatMap(taskProblems);
  }
  return taskProblems(document.toJS());
}

/** Read the interpreter of an executable file, including an env shebang with flags. */
function shebangInterpreter(text: string): string | undefined {
  const firstLine = text.replace(/^\uFEFF/u, '').split('\n', 1)[0] ?? '';
  if (!firstLine.startsWith('#!')) return undefined;
  const [executable, ...args] = firstLine.slice(2).trim().split(/\s+/u);
  const name = executable?.split('/').at(-1);
  if (name !== 'env') return name;
  return args
    .find((arg) => !arg.startsWith('-') && !arg.includes('='))
    ?.split('/')
    .at(-1);
}

const infrastructureDriver = 'infra/ansible/shell-driver';

/** Infrastructure shell helpers run through a neighboring TypeScript entry point. */
function drivesShellHelper(path: string, content: string): boolean {
  if (!path.startsWith('infra/') || shebangInterpreter(content) !== 'bun') return false;
  const module = /^import\s+\{\s*runInfraShell\s*\}\s+from\s+['"]([^'"]+)['"];/mu.exec(
    content,
  )?.[1];
  return (
    module !== undefined &&
    posix.join(posix.dirname(path), module).replace(/\.ts$/u, '') === infrastructureDriver &&
    /^process\.exitCode = await runInfraShell\(import\.meta\.path\);$/mu.test(content)
  );
}

function isInfrastructureHelper(files: PuniRuleReading['files'], path: string): boolean {
  if (
    !path.startsWith('infra/') ||
    !path.endsWith('.bash') ||
    !files.isShown(infrastructureDriver + '.ts')
  ) {
    return false;
  }
  const driver = path.replace(/\.bash$/u, '.ts');
  return (
    files.isShown(driver) &&
    drivesShellHelper(driver, files.readText(driver)) &&
    !files
      .readText(path)
      .replace(/^\uFEFF/u, '')
      .startsWith('#!')
  );
}

function isNativeInfrastructureScript(path: string, interpreter: string): boolean {
  if (interpreter === 'nft') {
    return /\.nft(?:\.j2)?$/u.test(path) || /^infra\/.*\/nftables\.conf\.j2$/u.test(path);
  }
  // Ansible loads modules through its own Python module interface.
  return (
    /^python/u.test(interpreter) && /^infra\/ansible\/roles\/[^/]+\/library\/[^/]+\.py$/u.test(path)
  );
}

export const requireBunScripts: PuniRepositoryRule = {
  id: 'code.bun',
  since: 17,
  remedy: 'write scripts and first-party server entry points in TypeScript and run them with Bun',
  judge({ files, scope }) {
    return files.listVisible(scope).flatMap((path) => {
      if (shellExtension.test(path)) {
        return isInfrastructureHelper(files, path) ? [] : [{ path, message: 'is a shell script' }];
      }
      const content = files.readText(path);
      if (drivesShellHelper(path, content)) {
        const helper = path.replace(/\.ts$/u, '.bash');
        if (!files.isShown(helper))
          return [{ path, message: `is missing its shell helper ${helper}` }];
      }
      const deployment = deploymentProblems(path, content).map((message) => ({ path, message }));
      const commands = launchCommands(path, content).flatMap(({ location, command }) => {
        const problem = badLaunch(command);
        return problem === undefined ? [] : [{ path, message: `${location} ${problem}` }];
      });
      const interpreter = shebangInterpreter(content);
      if (interpreter === undefined) return [...commands, ...deployment];
      if (shellInterpreter.test(interpreter)) {
        return [{ path, message: `uses the shell interpreter ${interpreter}` }];
      }
      if (
        !(interpreter === 'bun' && typescriptExtension.test(path)) &&
        !isNativeInfrastructureScript(path, interpreter)
      ) {
        return [{ path, message: `uses ${interpreter} and is not a Bun TypeScript entry point` }];
      }
      return [...commands, ...deployment];
    });
  },
};

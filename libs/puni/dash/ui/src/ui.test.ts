import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import type { PuniProcessOutcome, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import {
  closeAfterEach,
  fixtureRemotes,
  nodeHostModule,
  removeScratchDirectoriesAfterEach,
  runGit,
  runTestCliCommand,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniUiCommandSignatures } from './contract';
import { uiCommandBindings, uiParser } from './group';
import { dashUiModule } from './module';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const track = closeAfterEach();

const kit = 'libs/puni/ui/kit';
const designProgram = 'apps/puni/ui/design/src/main.ts';
const checkProgram = 'apps/puni/ui/design/src/design-check.ts';

/** Answers a command puni runs, or `undefined` to run it for real. */
type Answer = (argv: readonly string[], cwd: string) => PuniProcessOutcome | undefined;

const done: PuniProcessOutcome = { kind: 'exited', exitCode: 0, stdout: '', stderr: '' };

function open(answer: Answer) {
  const started: { readonly argv: readonly string[]; readonly cwd: string }[] = [];
  const host = track(
    DiBag.createBuilder().withInstalledModules([nodeHostModule]).buildContainer(),
  ).resolve('processRunner');
  const processRunner: PuniProcessRunner = {
    ...host,
    run(argv, options) {
      started.push({ argv, cwd: options.cwd });
      return answer(argv, options.cwd) ?? host.run(argv, options);
    },
    runAttached(argv, options) {
      started.push({ argv, cwd: options.cwd });
      const answered = answer(argv, options.cwd);
      if (answered === undefined) return host.runAttached(argv, options);
      return answered.kind === 'exited'
        ? { kind: 'exited', exitCode: answered.exitCode ?? 1 }
        : answered;
    },
  };
  const container = track(
    track(
      DiBag.createBuilder()
        .withInstalledModules([nodeHostModule, checkoutModule, dashUiModule])
        .buildContainer(),
    ).createIndependentContainer(['processRunner'], {
      processRunner: DiBag.providerWithLifetime({
        provider: () => processRunner,
        lifetime: 'singleton:one-per-container-tree',
      }),
    }),
  );
  const tables = { commands: uiCommandBindings, services: container.resolve('dashUiServices') };
  return {
    started,
    run: <Path extends keyof PuniUiCommandSignatures>(
      request: PuniUiCommandSignatures[Path]['request'] & { readonly kind: Path },
      cwd: string,
    ) => runTestCliCommand(tables, request.kind, request, cwd),
  };
}

function makeRepository(files: Readonly<Record<string, string>> = {}): string {
  const root = scratchDirectories.createDirectory('puni-dash-ui-');
  writeRepositoryFile(root, 'puni.json', formatRegistry('system-state', fixtureRemotes, 1));
  for (const [path, text] of Object.entries(files)) writeRepositoryFile(root, path, text);
  return root;
}

const kitFiles = {
  'package.json': '{ "devDependencies": { "react": "19.0.0" } }',
  [`${kit}/components.json`]: '{}',
  [`${kit}/tsconfig.json`]: '{}',
  [`${kit}/src/lib/cn.ts`]: 'export const cn = 1;\n',
};

const isShadcn = (argv: readonly string[]) => argv[2] === 'shadcn';
const isLint = (argv: readonly string[]) => argv[2] === 'nx';

describe('[p20] uiParser', () => {
  test.each([
    [[], { kind: 'help', path: ['ui'] }],
    [['add', 'button'], { kind: 'dash ui add', component: 'button' }],
    [['test-browser', 'puni-ui-kit'], { kind: 'dash ui test-browser', project: 'puni-ui-kit' }],
    [['design-system'], { kind: 'dash ui design-system', title: undefined, out: undefined }],
    [
      ['design-system', '--title=-PUNI UI-', '--out', 'tree'],
      { kind: 'dash ui design-system', title: '-PUNI UI-', out: 'tree' },
    ],
    [
      ['design-check', 'canvas', '-x.css'],
      { kind: 'dash ui design-check', paths: ['canvas', '-x.css'] },
    ],
  ])('%j parses', (line, value) => {
    expect(parse(uiParser, line)).toEqual({ success: true, value } as never);
  });

  test.each([
    'add',
    'add button label',
    'test-browser',
    'design-system tree',
    'design-check',
    'stray',
  ])('%j is refused', (line) => {
    expect(parse(uiParser, line.split(' ')).success).toBe(false);
  });
});

describe('[p20] dash ui add', () => {
  test.each(['../button', 'Button', '@acme/button', 'a--b', ''])(
    'the name %j is refused, exit 2, and nothing starts',
    async (component) => {
      const { run, started } = open(() => done);
      expect(await run({ kind: 'dash ui add', component }, makeRepository(kitFiles))).toEqual({
        code: 2,
        stdout: '',
        stderr: `error: component name ${JSON.stringify(component)} is refused; expected lower-case letters and digits joined by single hyphens\n`,
      });
      expect(started).toEqual([]);
    },
  );

  test('shadcn runs in a copy that is gone afterwards, and a file the fixer changed is put back byte for byte', async () => {
    const root = makeRepository(kitFiles);
    const cn = join(root, kit, 'src/lib/cn.ts');
    const font = join(root, kit, 'src/fonts/inter.woff2');
    const button = join(root, kit, 'src/components/button.tsx');
    const bytes = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0xff, 0xfe, 0x00, 0x80]);
    mkdirSync(dirname(font));
    writeFileSync(font, bytes);
    const { run, started } = open((argv, cwd) => {
      if (isShadcn(argv)) {
        expect(readFileSync(join(cwd, 'src/fonts/inter.woff2'))).toEqual(bytes);
        rmSync(join(cwd, 'src/lib/cn.ts'));
        writeFileSync(join(cwd, 'src/fonts/inter.woff2'), 'overwritten');
        writeRepositoryFile(cwd, 'src/components/button.tsx', "import { cn } from 'cn';\n");
        writeFileSync(join(cwd, 'src/components/button.woff2'), bytes);
        return done;
      }
      if (!isLint(argv)) return undefined;
      expect(readFileSync(button, 'utf8')).toBe(
        "import { cn } from '@puni-monorepo/ui-kit/lib/cn';\n",
      );
      writeFileSync(button, "import { cn } from '../lib/cn';\n");
      writeFileSync(cn, 'fixed\n');
      writeFileSync(font, 'fixed');
      return done;
    });
    expect(await run({ kind: 'dash ui add', component: 'button' }, root)).toEqual({
      code: 0,
      stdout: `${kit}/src/components/button.tsx\n${kit}/src/components/button.woff2\n`,
      stderr: '',
    });
    expect(readFileSync(cn, 'utf8')).toBe(kitFiles[`${kit}/src/lib/cn.ts`]);
    expect(readFileSync(font)).toEqual(bytes);
    expect(readFileSync(join(root, kit, 'src/components/button.woff2'))).toEqual(bytes);
    expect(readFileSync(button, 'utf8')).toBe("import { cn } from '../lib/cn';\n");
    const [shadcnRun] = started.filter(({ argv }) => isShadcn(argv));
    expect(shadcnRun?.cwd).toEndWith(`/${kit}`);
    expect(shadcnRun?.cwd).not.toStartWith(root);
    expect(existsSync((shadcnRun?.cwd ?? '').slice(0, -kit.length))).toBe(false);
    expect(started.filter(({ argv }) => isLint(argv))).toEqual([
      {
        argv: [
          ...['bunx', '--no-install', 'nx', 'run', 'puni-ui-kit:lint'],
          ...['--fix', '--skip-nx-cache', '--output-style=static'],
        ],
        cwd: root,
      },
    ]);
  });

  test('a run that writes the component and exits non-zero fails, and the kit never holds the component', async () => {
    const root = makeRepository(kitFiles);
    const { run } = open((argv, cwd) => {
      if (!isShadcn(argv)) return undefined;
      writeRepositoryFile(cwd, 'src/components/button.tsx', 'export {};\n');
      return { kind: 'exited', exitCode: 7, stdout: '', stderr: 'the registry went away\n' };
    });
    expect(await run({ kind: 'dash ui add', component: 'button' }, root)).toEqual({
      code: 1,
      stdout: '',
      stderr:
        'error: component button is not added, and the kit is as it was: shadcn exited with code 7; shadcn printed: the registry went away\n',
    });
    expect(existsSync(join(root, kit, 'src/components'))).toBe(false);
  });

  test('a file already in the kit that imports through the alias fails the command, which leaves it as it was', async () => {
    const card = `${kit}/src/components/card.tsx`;
    const text = "import { cn } from '@puni-monorepo/ui-kit/lib/cn';\n";
    const example =
      "/** @example import { Tabs } from '@puni-monorepo/ui-kit/components/tabs' */\n";
    const root = makeRepository({
      ...kitFiles,
      [card]: text,
      [`${kit}/src/components/tabs.tsx`]: example,
    });
    const { run } = open((argv, cwd) => {
      if (isShadcn(argv)) {
        writeRepositoryFile(cwd, 'src/components/button.tsx', 'export {};\n');
        return done;
      }
      return isLint(argv) ? { ...done, stdout: 'the lint of the kit\n' } : undefined;
    });
    expect(await run({ kind: 'dash ui add', component: 'button' }, root)).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: ${card} still imports through @puni-monorepo/ui-kit/* or cn; make those imports relative by hand; the run wrote ${kit}/src/components/button.tsx; the lint printed: the lint of the kit\n`,
    });
    expect(readFileSync(join(root, card), 'utf8')).toBe(text);
  });

  test('a copy that cannot be made fails naming the tool, before shadcn starts', async () => {
    const root = makeRepository(kitFiles);
    const { run, started } = open((argv) =>
      argv[0] === 'cp' ? { ...done, exitCode: 1, stderr: 'no space left\n' } : undefined,
    );
    expect(await run({ kind: 'dash ui add', component: 'button' }, root)).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: the copy of ${kit} that shadcn and the lint are run against failed: cp printed: no space left\n`,
    });
    expect(started.filter(({ argv }) => isShadcn(argv))).toEqual([]);
  });

  test('a bunx that cannot start fails in one line, and the kit is as it was', async () => {
    const root = makeRepository(kitFiles);
    const { run } = open((argv) =>
      isShadcn(argv) ? { kind: 'unstarted', reason: 'no such file' } : undefined,
    );
    expect(await run({ kind: 'dash ui add', component: 'button' }, root)).toEqual({
      code: 1,
      stdout: '',
      stderr: 'error: bunx could not start: no such file\n',
    });
    expect(existsSync(join(root, kit, 'package.json'))).toBe(false);
    expect(readFileSync(join(root, kit, 'tsconfig.json'), 'utf8')).toBe('{}');
  });

  test.each([
    ['{', 'error: package.json is not valid JSON: '],
    ['[]', 'error: package.json is not a JSON object\n'],
    [
      '{ "devDependencies": 1 }',
      'error: package.json holds devDependencies that are no JSON object\n',
    ],
  ])('a root package.json of %j fails naming it, exit 1', async (text, message) => {
    const root = makeRepository({ ...kitFiles, 'package.json': text });
    const { run, started } = open(() => undefined);
    const added = await run({ kind: 'dash ui add', component: 'button' }, root);
    expect(added.stderr).toStartWith(message);
    expect(added.code).toBe(1);
    expect(started.filter(({ argv }) => isShadcn(argv))).toEqual([]);
  });
});

describe('[p20] dash ui test-browser', () => {
  test('runs each browser test Git shows under src of the project, in its directory, and answers the exit code', async () => {
    const root = makeRepository({
      '.gitignore': 'ignored/\n',
      'libs/shown/project.json': '{ "name": "shown" }',
      'libs/shown/one.browser.test.ts': '',
      'libs/shown/src/a.browser.test.ts': '',
      'libs/shown/src/b/c.browser.test.tsx': '',
      'libs/shown/src/b/d.test.ts': '',
      'libs/shown/src/ignored/e.browser.test.ts': '',
      'libs/shown/src/inner/project.json': '{ "name": "inner" }',
      'libs/shown/src/inner/f.browser.test.ts': '',
    });
    runGit(root, ['init', '-q']);
    const { run, started } = open((argv) =>
      argv[0] === 'bun' ? { ...done, exitCode: 4 } : undefined,
    );
    expect(await run({ kind: 'dash ui test-browser', project: 'shown' }, root)).toEqual({
      code: 4,
      stdout: '',
      stderr: '',
    });
    expect(started.filter(({ argv }) => argv[0] !== 'git')).toEqual([
      {
        argv: [
          ...['bun', 'test', './src/a.browser.test.ts', './src/b/c.browser.test.tsx'],
          '--timeout=60000',
        ],
        cwd: join(root, 'libs/shown'),
      },
    ]);
  });

  test('in a repository with no project it says so, exit 1', async () => {
    const root = makeRepository();
    runGit(root, ['init', '-q']);
    const { run } = open(() => undefined);
    expect(await run({ kind: 'dash ui test-browser', project: 'shown' }, root)).toEqual({
      code: 1,
      stdout: '',
      stderr: 'error: no project named shown; there are no projects\n',
    });
  });
});

describe('[p20] dash ui design-system', () => {
  test('a title that starts with a dash and an absolute directory reach the program as they are', async () => {
    const root = makeRepository({ [designProgram]: '' });
    const { run, started } = open(() => done);
    const request = { kind: 'dash ui design-system', title: '-x', out: '/elsewhere/tree' } as const;
    expect((await run(request, root)).code).toBe(0);
    expect(started).toEqual([
      { argv: ['bun', designProgram, '--out=/elsewhere/tree', '--title=-x'], cwd: root },
    ]);
  });

  test('a bun that cannot start is one error line', async () => {
    const root = makeRepository({ [designProgram]: '' });
    const { run } = open(() => ({ kind: 'unstarted', reason: 'no such file' }));
    const request = { kind: 'dash ui design-system', title: undefined, out: undefined } as const;
    expect(await run(request, root)).toEqual({
      code: 1,
      stdout: '',
      stderr: 'error: bun could not start: no such file\n',
    });
  });
});

describe('[p20] dash ui design-check', () => {
  test("the paths reach the design app's check program as they are, in the working directory", async () => {
    const root = makeRepository({ [checkProgram]: '' });
    const below = join(root, 'canvas');
    mkdirSync(below);
    const { run, started } = open(() => ({ ...done, exitCode: 1 }));
    const request = { kind: 'dash ui design-check', paths: ['-a.css', 'Probe.dc.html'] } as const;
    expect((await run(request, below)).code).toBe(1);
    expect(started).toEqual([
      { argv: ['bun', join(root, checkProgram), '--', '-a.css', 'Probe.dc.html'], cwd: below },
    ]);
  });

  test('a repository without the check program is refused, exit 2, and nothing starts', async () => {
    const { run, started } = open(() => done);
    const request = { kind: 'dash ui design-check', paths: ['canvas'] } as const;
    expect(await run(request, makeRepository())).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: ${checkProgram} is absent; puni dash ui design-system and design-check work only in a repository that holds the design app\n`,
    });
    expect(started).toEqual([]);
  });
});

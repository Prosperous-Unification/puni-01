import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  latestRulesVersion,
  lintRuleBacking,
  principles,
  ruleBacking,
  type PuniCheckBacking,
} from '@puni-monorepo/burokrat-check';

const root = new URL('../', import.meta.url).pathname;

/** Every file git shows under `directory`, tracked or untracked and not ignored. */
function listVisible(directory: string): string[] {
  const child = Bun.spawnSync(
    ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', directory],
    { cwd: root },
  );
  if (child.exitCode !== 0) throw new Error(`git ls-files failed: ${child.stderr.toString()}`);
  return child.stdout
    .toString()
    .split('\0')
    .filter((path) => path !== '');
}

/** What each layout test backs, by its name; filled as the file's tests are declared. */
const guardBacking = new Map<string, PuniCheckBacking>();

/** A layout test that names the principle, the public line or the shape it backs. */
function guard(backing: PuniCheckBacking, name: string, run: () => void): void {
  guardBacking.set(name, backing);
  test(name, run);
}

const userPlatformLayers = ['domain', 'port', 'contract', 'application', 'adapter'];

/**
 * Whether `tags` are a library's scope and its one other tag: a type, or in the user-platform
 * partition a layer, which the boundary lint judges it by. Its testing library keeps its type.
 * The ui partition's types are its own: `type:lib`, and `type:testing` for its test helpers.
 */
function areLibraryTags(role: string, library: string, tags: readonly string[]): boolean {
  if (tags.length !== 2 || !tags.includes(`scope:${role}`)) return false;
  const kind = tags.find((tag) => tag !== `scope:${role}`) ?? '';
  if (role === 'user-platform') {
    return library === 'testing'
      ? kind === 'type:testing'
      : userPlatformLayers.some((layer) => kind === `layer:${layer}`);
  }
  if (role === 'ui') return ['type:lib', 'type:testing'].includes(kind);
  return kind.startsWith('type:') && (role === 'shared') === (kind !== 'type:group');
}

const isTest = (path: string) => /\.test(-host)?\.tsx?$/u.test(path);

/** Whether `tags` are the scope of the user-platform partition and the one layer of its apps. */
function areUserPlatformAppTags(tags: readonly string[]): boolean {
  return tags.length === 2 && tags.includes('scope:user-platform') && tags.includes('layer:app');
}

/** This repository's libraries that `text`, a transport file, imports though its layer may not. */
function findRefusedTransportImports(text: string): string[] {
  const imported = [...text.matchAll(/(?:from|import)\s*\(?\s*'@puni-monorepo\/([^']+)'/gu)];
  return imported.flatMap(([, name = '']) => {
    // shared-failures is how the lint makes every file read a caught value.
    if (name === 'shared-failures') return [];
    const library = /^user-platform-(.+)$/u.exec(name)?.[1];
    if (library === undefined) return [name];
    const project = join(root, 'libs/puni/user-platform', library, 'project.json');
    const { tags = [] } = JSON.parse(readFileSync(project, 'utf8')) as { tags?: string[] };
    return tags.includes('layer:application') || tags.includes('layer:contract') ? [] : [name];
  });
}

describe('[p10] what the gate runs', () => {
  guard('one-home', "a record's topics are split only by recordTopicsOf", () => {
    const home = 'libs/puni/shared/records/src/record-values.ts';
    const splitting = [...listVisible('apps'), ...listVisible('libs')]
      .filter((path) => /\.tsx?$/u.test(path) && !isTest(path) && path !== home)
      .filter((path) =>
        /topics?\b[^\n]*\.split\(\s*['"`],/u.test(readFileSync(join(root, path), 'utf8')),
      )
      .map(
        (path) =>
          `${path}: read a record's topics with recordTopicsOf from @puni-monorepo/shared-records`,
      );
    expect(splitting).toEqual([]);
  });

  guard('shape', 'no test is skipped, focused or left to do', () => {
    const marked = [...listVisible('apps'), ...listVisible('libs'), ...listVisible('tests')]
      .filter((path) => isTest(path))
      .filter((path) =>
        /\bx(?:test|it|describe)\s*\(|\b(?:test|it|describe)(?:\.(?:concurrent|serial))?\.(?:skip|only|todo|skipIf|if|failing|failingIf|todoIf)\b/u.test(
          readFileSync(join(root, path), 'utf8'),
        ),
      );
    expect(marked).toEqual([]);
  });

  guard(
    'one-home',
    'no test writes the latest rules version as a number, so a new rules version changes no fixture',
    () => {
      const pin = new RegExp(
        String.raw`(?:"rules(?:-version)?"\s*:\s*|\brules(?:Version)?:\s*|->\s*)${String(latestRulesVersion)}\b`,
        'u',
      );
      const pinned = [...listVisible('apps'), ...listVisible('libs'), ...listVisible('tests')]
        .filter((path) => isTest(path))
        .filter((path) => pin.test(readFileSync(join(root, path), 'utf8')));
      expect(pinned).toEqual([]);
    },
  );
});

describe('[p20] how tests run the CLI', () => {
  guard(
    'shape',
    'a test that spawns the entrypoint sets CLAUDECODE and AGENT to 0, since Bun changes its output under agents',
    () => {
      const spawning = [...listVisible('apps'), ...listVisible('libs'), ...listVisible('tests')]
        .filter((path) => isTest(path))
        .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }))
        .filter(
          ({ text }) => text.includes("new URL('./entrypoint.ts'") && /Bun\.spawn/u.test(text),
        );
      expect(spawning.length).toBeGreaterThan(0);
      expect(
        spawning
          .filter(({ text }) => !(text.includes("CLAUDECODE: '0'") && text.includes("AGENT: '0'")))
          .map(({ path }) => path),
      ).toEqual([]);
    },
  );
});

describe('[p20] where code may live', () => {
  guard('shape', 'the app holds only its wiring files besides tests', () => {
    const source = listVisible('apps/puni/cli/src').filter((path) => !isTest(path));
    expect(source.map((path) => path.replace('apps/puni/cli/src/', '')).sort()).toEqual([
      'composition.check.ts',
      'composition.ts',
      'entrypoint.ts',
      'failures.ts',
      'main.ts',
      'package-sdk.ts',
      'package-workflow.ts',
      'package.ts',
      'root-parser.ts',
      'sdk.ts',
      'shipped/AGENTS.d.md.ts',
      'shipped/AGENTS.md',
      'shipped/puni.json',
    ]);
  });

  guard('shape', 'every library with services has module.ts and module.check.ts', () => {
    const files = listVisible('libs');
    const libraries = [
      ...new Set(files.flatMap((path) => /^libs\/[^/]+\/[^/]+\/[^/]+/u.exec(path) ?? [])),
    ];
    const services = libraries.filter((library) =>
      files.some(
        (path) =>
          path === `${library}/src/module.ts` ||
          (path.startsWith(`${library}/src/`) &&
            /\.(command|feature|resource|repository)\.tsx?$/u.test(path)),
      ),
    );
    expect(services.length).toBeGreaterThan(0);
    const missing = services.flatMap((library) =>
      ['module.ts', 'module.check.ts']
        .map((name) => `${library}/src/${name}`)
        .filter((path) => !existsSync(join(root, path))),
    );
    expect(missing).toEqual([]);
  });

  guard('one-home', 'the shipped AGENTS.md is the root AGENTS.md, as a symlink', () => {
    const path = 'apps/puni/cli/src/shipped/AGENTS.md';
    const child = Bun.spawnSync(['git', 'ls-files', '-s', '--', path], { cwd: root });
    expect(child.stdout.toString().split(' ')[0]).toBe('120000');
    expect(readlinkSync(join(root, path))).toBe('../../../../../AGENTS.md');
  });

  guard('one-home', 'failure kinds are defined only in a failures.ts', () => {
    const defining = listVisible('libs')
      .filter((path) => /\.tsx?$/u.test(path) && !isTest(path) && !path.endsWith('/failures.ts'))
      .filter((path) => /\bdefineException\b/u.test(readFileSync(join(root, path), 'utf8')));
    expect(defining).toEqual([]);
  });

  guard('one-home', "a module's label is its project's name", () => {
    const modules = listVisible('libs').filter((path) => path.endsWith('/src/module.ts'));
    expect(modules.length).toBeGreaterThan(0);
    const wrong = modules.flatMap((path) => {
      const label = /moduleLabel: '([^']+)'/u.exec(readFileSync(join(root, path), 'utf8'))?.[1];
      const project = join(root, path.replace(/\/src\/module\.ts$/u, ''), 'project.json');
      const { name } = JSON.parse(readFileSync(project, 'utf8')) as { name: string };
      return label === name ? [] : [`${path}: ${String(label)} is not ${name}`];
    });
    expect(wrong).toEqual([]);
  });

  guard('fail-loudly', "a failure's tag names its library's alias", () => {
    const { compilerOptions } = JSON.parse(
      readFileSync(join(root, 'tsconfig.base.json'), 'utf8'),
    ) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    const aliases = new Map(
      Object.entries(compilerOptions.paths).map(([alias, [index = '']]) => [
        index.replace(/^\.\//u, '').replace(/\/index\.ts$/u, ''),
        alias.replace('@puni-monorepo/', ''),
      ]),
    );
    const failures = listVisible('libs').filter((path) => path.endsWith('/src/failures.ts'));
    expect(failures.length).toBeGreaterThan(0);
    const wrong = failures.flatMap((path) => {
      const prefix = `puni/${String(aliases.get(path.replace(/\/failures\.ts$/u, '')))}/`;
      return [...readFileSync(join(root, path), 'utf8').matchAll(/tag: '([^']+)'/gu)]
        .map(([, tag = '']) => tag)
        .filter((tag) => !tag.startsWith(prefix))
        .map((tag) => `${path}: ${tag} does not start ${prefix}`);
    });
    expect(wrong).toEqual([]);
  });

  guard('fail-loudly', "a module's graph is checked at compile time", () => {
    const modules = listVisible('libs').filter((path) => path.endsWith('/src/module.ts'));
    expect(
      modules.filter((path) => {
        const check = join(root, path.replace(/module\.ts$/u, 'module.check.ts'));
        return !(
          existsSync(check) &&
          readFileSync(check, 'utf8').includes('verifyGraphAtCompileTime() satisfies void')
        );
      }),
    ).toEqual([]);
  });

  guard('one-home', "a library's name, tags and alias follow from its path", () => {
    const { compilerOptions } = JSON.parse(
      readFileSync(join(root, 'tsconfig.base.json'), 'utf8'),
    ) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    const projects = listVisible('libs').filter((path) => path.endsWith('/project.json'));
    expect(projects.length).toBeGreaterThan(0);
    const wrong = projects.flatMap((path) => {
      const [, role = '', library = ''] =
        /^libs\/puni\/([^/]+)\/([^/]+)\/project\.json$/u.exec(path) ?? [];
      const { name, tags = [] } = JSON.parse(readFileSync(join(root, path), 'utf8')) as {
        name: string;
        tags?: string[];
      };
      const alias = compilerOptions.paths[`@puni-monorepo/${role}-${library}`]?.[0];
      return [
        ...(name === `puni-${role}-${library}` ? [] : [`${path}: name ${name}`]),
        ...(areLibraryTags(role, library, tags) ? [] : [`${path}: tags ${tags.join(',')}`]),
        ...(alias === `./libs/puni/${role}/${library}/src/index.ts`
          ? []
          : [`${path}: alias ${String(alias)}`]),
      ];
    });
    expect(wrong).toEqual([]);
  });

  guard('shape', 'a user-platform library carries exactly one layer tag', () => {
    const libraries = listVisible('libs/puni/user-platform').flatMap((path) => {
      const library = /^libs\/puni\/user-platform\/([^/]+)\/project\.json$/u.exec(path)?.[1];
      if (library === undefined) return [];
      const { tags = [] } = JSON.parse(readFileSync(join(root, path), 'utf8')) as {
        tags?: string[];
      };
      return [{ library, tags }];
    });
    expect(libraries.length).toBeGreaterThan(0);
    expect(
      libraries.filter(({ library, tags }) => !areLibraryTags('user-platform', library, tags)),
    ).toEqual([]);

    const scope = 'scope:user-platform';
    const judged: readonly (readonly [string, string, readonly string[], boolean])[] = [
      ['user-platform', 'store', [scope, 'layer:adapter'], true],
      ['user-platform', 'store', [scope], false],
      ['user-platform', 'store', [scope, 'type:group'], false],
      ['user-platform', 'store', [scope, 'layer:app'], false],
      ['user-platform', 'store', [scope, 'layer:storage'], false],
      ['user-platform', 'store', [scope, 'layer:adapter', 'layer:port'], false],
      ['user-platform', 'store', [scope, 'layer:adapter', 'type:group'], false],
      ['user-platform', 'store', [scope, 'type:testing'], false],
      ['user-platform', 'testing', [scope, 'type:testing'], true],
      ['user-platform', 'testing', [scope, 'layer:adapter'], false],
      ['dash', 'ops', ['scope:dash', 'type:group'], true],
      ['dash', 'ops', ['scope:dash', 'layer:domain'], false],
      ['dash', 'ops', ['scope:dash', 'type:shared'], false],
      ['shared', 'nx', ['scope:shared', 'type:plugin'], true],
      ['shared', 'nx', ['scope:shared', 'type:group'], false],
      ['shared', 'nx', ['scope:shared', 'layer:domain'], false],
      ['ui', 'kit', ['scope:ui', 'type:lib'], true],
      ['ui', 'testing', ['scope:ui', 'type:testing'], true],
      ['ui', 'kit', ['scope:ui'], false],
      ['ui', 'kit', ['scope:ui', 'type:group'], false],
      ['ui', 'kit', ['scope:ui', 'type:shared'], false],
      ['ui', 'kit', ['scope:ui', 'layer:domain'], false],
      ['ui', 'kit', ['scope:shared', 'type:lib'], false],
      ['dash', 'ops', ['scope:dash', 'type:lib'], false],
      ['dash', 'ops', ['scope:dash', 'type:testing'], false],
    ];
    for (const [role, library, tags, accepted] of judged) {
      expect([role, library, tags, areLibraryTags(role, library, tags)]).toEqual([
        role,
        library,
        tags,
        accepted,
      ]);
    }
  });

  guard('shape', 'a user-platform app carries layer:app and no other layer tag', () => {
    const apps = listVisible('apps/puni/user-platform').flatMap((path) => {
      const app = /^apps\/puni\/user-platform\/([^/]+)\//u.exec(path)?.[1];
      return app === undefined ? [] : [app];
    });
    expect(apps.length).toBeGreaterThan(0);
    const wrong = [...new Set(apps)].filter((app) => {
      const path = join(root, 'apps/puni/user-platform', app, 'project.json');
      if (!existsSync(path)) return true;
      const { tags = [] } = JSON.parse(readFileSync(path, 'utf8')) as { tags?: string[] };
      return !areUserPlatformAppTags(tags);
    });
    expect(wrong).toEqual([]);

    const scope = 'scope:user-platform';
    expect(areUserPlatformAppTags([scope, 'layer:app'])).toBe(true);
    for (const tags of [
      [scope],
      [scope, 'layer:adapter'],
      [scope, 'layer:app', 'layer:adapter'],
      [scope, 'type:app'],
      ['layer:app'],
      ['scope:app', 'layer:app'],
    ]) {
      expect([tags, areUserPlatformAppTags(tags)]).toEqual([tags, false]);
    }
  });

  guard('shape', 'an app transport folder imports only application and contract libraries', () => {
    const transport = listVisible('apps/puni/user-platform').filter(
      (path) =>
        /^apps\/puni\/user-platform\/[^/]+\/src\/transport\/.*\.tsx?$/u.test(path) && !isTest(path),
    );
    expect(transport.length).toBeGreaterThan(0);
    const refused = transport.flatMap((path) =>
      findRefusedTransportImports(readFileSync(join(root, path), 'utf8')).map(
        (name) => `${path} imports ${name}`,
      ),
    );
    expect(refused).toEqual([]);

    const imports = (name: string) => `import { value } from '@puni-monorepo/${name}';\n`;
    const adapters = ['user-platform-store', 'user-platform-ports', 'shared-checkout'];
    expect(findRefusedTransportImports(adapters.map(imports).join(''))).toEqual(adapters);
    expect(findRefusedTransportImports(imports('user-platform-contracts'))).toEqual([]);
  });

  guard('shape', 'every code file of a library lives in its src directory', () => {
    const code = listVisible('libs').filter((path) => /\.[cm]?[jt]sx?$/u.test(path));
    expect(code.length).toBeGreaterThan(0);
    expect(code.filter((path) => !/^libs\/[^/]+\/[^/]+\/[^/]+\/src\//u.test(path))).toEqual([]);
  });
});

describe('[p20] what the repository says', () => {
  guard('state', 'no page, prompt or comment marks something as old instead of deleting it', () => {
    const history =
      /\b(?:formerly|previously|deprecated|renamed from|was renamed|legacy|obsolete)\b/iu;
    const prose = [...listVisible('wiki'), 'AGENTS.md', ...listVisible('libs')].filter((path) =>
      path.endsWith('.md'),
    );
    const code = [...listVisible('apps'), ...listVisible('libs')].filter(
      (path) => /\.[cm]?tsx?$/u.test(path) && !isTest(path),
    );
    const marked = [
      ...prose.filter((path) => history.test(readFileSync(join(root, path), 'utf8'))),
      ...code.filter((path) =>
        readFileSync(join(root, path), 'utf8')
          .split('\n')
          .some((line) => /^\s*(?:\/?\*|\/\/)/u.test(line) && history.test(line)),
      ),
    ];
    expect(marked).toEqual([]);
  });

  guard(
    'state',
    'markdown under apps and libs is text that code imports, so no note or plan lives there',
    () => {
      const code = [...listVisible('apps'), ...listVisible('libs')].filter((path) =>
        /\.[cm]?tsx?$/u.test(path),
      );
      const imported = new Set(
        code.flatMap((path) =>
          [
            ...readFileSync(join(root, path), 'utf8').matchAll(
              /from '(\.{1,2}\/[^']+\.md)' with \{ type: 'text' \}/gu,
            ),
          ].map((match) => join(path, '..', match[1] ?? '')),
        ),
      );
      const stray = [...listVisible('apps'), ...listVisible('libs')].filter(
        (path) =>
          path.endsWith('.md') &&
          path !== 'apps/puni/cli/src/shipped/AGENTS.md' &&
          !imported.has(path),
      );
      expect(stray).toEqual([]);
    },
  );

  guard(
    'one-home',
    'no sentence of eight words or more is typed in two pages of agent text',
    () => {
      const pages = [
        'AGENTS.md',
        'README.md',
        ...listVisible('wiki'),
        ...listVisible('libs'),
      ].filter((path) => path.endsWith('.md'));
      const homes = new Map<string, string[]>();
      for (const path of pages) {
        const text = readFileSync(join(root, path), 'utf8')
          .replace(/^---\n[\s\S]*?\n---\n/u, '')
          .replace(/```[\s\S]*?```/gu, '')
          .replace(/\s+/gu, ' ');
        for (const piece of text.split(/(?<=[.!?])\s+/u)) {
          const sentence = piece
            .replace(/^[-*\d.#>\s]+/u, '')
            .trim()
            .toLowerCase();
          if (sentence.split(' ').length < 8) continue;
          const found = homes.get(sentence) ?? [];
          if (!found.includes(path)) homes.set(sentence, [...found, path]);
        }
      }
      expect([...homes].filter(([, paths]) => paths.length > 1)).toEqual([]);
    },
  );
});

describe('[p20] how code fails', () => {
  guard(
    'fail-loudly',
    'no catch block is empty: it handles the failure or says in a comment why none is due',
    () => {
      const empty = [...listVisible('apps'), ...listVisible('libs')]
        .filter((path) => /\.[cm]?tsx?$/u.test(path))
        .filter((path) =>
          /\bcatch\s*(?:\([^)]*\)\s*)?\{\s*\}/u.test(readFileSync(join(root, path), 'utf8')),
        );
      expect(empty).toEqual([]);
    },
  );
});

describe('[p20] how the rules and the checks fit', () => {
  test("AGENTS.md's rules are the principles, in their order", () => {
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    const section = agents.slice(agents.indexOf('## Rules'));
    const titles = [...section.matchAll(/^\d+\. \*\*(.+?)\.\*\*/gmu)].map((match) => match[1]);
    expect(titles).toEqual(Object.values(principles));
  });

  test('every principle is backed by a repository rule, a lint rule or a layout test', () => {
    const backed = new Set([
      ...Object.values(ruleBacking),
      ...Object.values(lintRuleBacking),
      ...guardBacking.values(),
    ]);
    expect(Object.keys(principles).filter((id) => !backed.has(id as PuniCheckBacking))).toEqual([]);
  });
});

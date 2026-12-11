import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { lintRuleBacking } from '@puni-monorepo/burokrat-check';
import tseslint from 'typescript-eslint';

const root = new URL('../../../../', import.meta.url).pathname;

/** The repository's ESLint configuration, without the type-checked rules a virtual file cannot feed. */
const eslint = new ESLint({
  cwd: root,
  overrideConfig: [{ files: ['**/*.ts'], ...tseslint.configs.disableTypeChecked }],
});

/** The ids of every rule `source` breaks as the file at `path`, Nx boundaries left aside. */
async function lintRules(path: string, source: string): Promise<string[]> {
  const [report] = await eslint.lintText(`${source}\n`, { filePath: join(root, path) });
  return (report?.messages ?? [])
    .map((entry) => entry.ruleId ?? `unused directive: ${entry.message}`)
    .filter((rule) => rule !== '@nx/enforce-module-boundaries');
}

const check = 'libs/puni/burokrat/check/src';
const longFile = Array.from(
  { length: 401 },
  (_line, index) => `export const a${String(index)} = 1;`,
);

const adapters = 'libs/puni/shared/adapters/src';
const builtins = 'libs/puni/workflow/builtins/src';

/** The writers every row of the puni/scrubbed-writes rule may call, and what they are given. */
const sinks = [
  'export declare const db: { query(sql: string): { run(...values: unknown[]): void } };',
  'export declare const files: { writeText(path: string, text: string): void };',
  'export declare const fileSystem: { write(path: string, text: string): void };',
  'export declare const client: { callTool(request: { name: string; arguments: unknown }): void };',
  'export declare function appendFileSync(path: string, text: string): void;',
  'export declare const sql: string, path: string, address: string, name: string, input: object;',
  'export declare const record: object, entry: object, body: object, old: object, number: string;',
  'export declare const done: { kind: string; reason: string; stdout: string; stderr: string };',
].join('\n');

/** Each shape of a write of failure text the rule refuses: what it writes, and where. */
const unscrubbedWrites: readonly (readonly [string, string, string])[] = [
  [
    'a database row of JSON',
    `${adapters}/x.repository.ts`,
    'db.query(sql).run(JSON.stringify(record));',
  ],
  [
    'a JSON line appended to a file',
    `${adapters}/x.repository.ts`,
    'appendFileSync(path, `${JSON.stringify(entry)}\\n`);',
  ],
  [
    'a JSON request body',
    `${adapters}/x.repository.ts`,
    "void fetch(address, { method: 'POST', body: JSON.stringify(body) });",
  ],
  [
    'JSON built into a const before it is written',
    `${adapters}/x.repository.ts`,
    'const text = JSON.stringify(record);\nconst row = [text];\ndb.query(sql).run(...row);',
  ],
  [
    'a leaf journal that scrubs one entry of the JSON it writes',
    `${builtins}/x.ts`,
    'files.writeText(path, JSON.stringify({ ...old, [number]: scrubbedFields(entry) }));',
  ],
  [
    'a converge log of process output',
    'libs/puni/dash/ops/src/x.resource.ts',
    "fileSystem.write(path, done.kind === 'unstarted' ? done.reason : `${done.stdout}\\n${done.stderr}`);",
  ],
  [
    'failure text held in a const before it is written',
    `${builtins}/x.ts`,
    'function log(failure: { reason: string }) {\n  const line = `failed: ${failure.reason}`;\n  files.writeText(path, line);\n}\nlog(done);',
  ],
  [
    "an MCP tool call's arguments",
    `${adapters}/x.repository.ts`,
    'client.callTool({ name, arguments: { ...input } });',
  ],
  [
    "an MCP tool call's arguments, built into a const",
    `${adapters}/x.repository.ts`,
    'const request = { name, arguments: input };\nclient.callTool(request);',
  ],
];

/** Each shape of `unscrubbedWrites` as the rule allows it. */
const scrubbedWrites: readonly (readonly [string, string, string])[] = [
  [
    'a database row of JSON',
    `${adapters}/x.repository.ts`,
    'db.query(sql).run(JSON.stringify(scrubbedFields(record)));',
  ],
  [
    'JSON built into a const before it is written',
    `${adapters}/x.repository.ts`,
    'const scrubbed = scrubbedFields(record);\nconst text = JSON.stringify(scrubbed);\ndb.query(sql).run(text);',
  ],
  [
    'a leaf journal',
    `${builtins}/x.ts`,
    'files.writeText(path, JSON.stringify(scrubbedFields({ ...old, [number]: entry })));',
  ],
  [
    'a converge log of process output',
    'libs/puni/dash/ops/src/x.resource.ts',
    "fileSystem.write(\n  path,\n  corj.scrubText(done.kind === 'unstarted' ? done.reason : `${done.stdout}\\n${done.stderr}`),\n);",
  ],
  [
    "an MCP tool call's arguments",
    `${adapters}/x.repository.ts`,
    'const request = { name, arguments: scrubbedFields(input) };\nclient.callTool(request);',
  ],
];

const refused: readonly (readonly [string, string, string, string])[] = [
  ['a production file over 400 lines', `${check}/x.ts`, longFile.join('\n'), 'max-lines'],
  ['a variable named data', `${check}/x.ts`, 'export const data = 1;', 'id-denylist'],
  [
    'a parameter named item',
    `${check}/x.test.ts`,
    'export const f = (item: number) => item;',
    'id-denylist',
  ],
  [
    'a disable directive without a description',
    `${check}/x.ts`,
    '// eslint-disable-next-line no-debugger\ndebugger;',
    '@eslint-community/eslint-comments/require-description',
  ],
  [
    'a disable directive that disables nothing',
    `${check}/x.ts`,
    '// eslint-disable-next-line no-debugger -- nothing here stops\nexport const a = 1;',
    "unused directive: Unused eslint-disable directive (no problems were reported from 'no-debugger').",
  ],
  [
    'a @param naming no parameter',
    `${check}/x.ts`,
    '/**\n * Adds.\n *\n * @param b the other\n */\nexport function f(a: number): number {\n  return a;\n}',
    'jsdoc/check-param-names',
  ],
  [
    'an unknown tag',
    `${check}/x.ts`,
    '/** @frobnicate */\nexport const a = 1;',
    'jsdoc/check-tag-names',
  ],
  [
    'a JSDoc type in TypeScript',
    `${check}/x.ts`,
    '/**\n * Adds.\n *\n * @param {number} a the number\n */\nexport function f(a: number): number {\n  return a;\n}',
    'jsdoc/no-types',
  ],
  [
    'a @param without a description',
    `${check}/x.ts`,
    '/**\n * Adds.\n *\n * @param a\n */\nexport function f(a: number): number {\n  return a;\n}',
    'jsdoc/require-param-description',
  ],
  [
    'a @returns without a description',
    `${check}/x.ts`,
    '/**\n * Adds.\n *\n * @returns\n */\nexport function f(): number {\n  return 1;\n}',
    'jsdoc/require-returns-description',
  ],
  [
    'an empty tag with content',
    `${check}/x.ts`,
    '/** @internal yes */\nexport const a = 1;',
    'jsdoc/empty-tags',
  ],
  [
    'a rule reading Date.now',
    `${check}/x.rule.ts`,
    'export const a = Date.now();',
    'no-restricted-properties',
  ],
  [
    'a feature constructing the current date',
    `${check}/x.feature.ts`,
    'export const a = new Date();',
    'no-restricted-syntax',
  ],
  [
    'a resource reading performance.now',
    `${check}/x.resource.ts`,
    'export const a = performance.now();',
    'no-restricted-properties',
  ],
  [
    'domain reading Bun.nanoseconds',
    `${check}/x.ts`,
    'export const a = Bun.nanoseconds();',
    'no-restricted-properties',
  ],
  ['a rule calling Date', `${check}/x.rule.ts`, 'export const a = Date();', 'no-restricted-syntax'],
  [
    'a rule reading globalThis.Date.now',
    `${check}/x.rule.ts`,
    'export const a = globalThis.Date.now();',
    'no-restricted-properties',
  ],
  [
    'a feature constructing globalThis.Date',
    `${check}/x.feature.ts`,
    'export const a = new globalThis.Date();',
    'no-restricted-properties',
  ],
  [
    'a command constructing the current date',
    `${check}/x.command.ts`,
    'export const a = new Date();',
    'no-restricted-syntax',
  ],
  [
    'wiring reading Date.now',
    `${check}/group.ts`,
    'export const a = Date.now();',
    'no-restricted-properties',
  ],
  ['domain writing to the console', `${check}/x.ts`, "console.log('x');", 'no-console'],
  [
    'a repository writing to the console',
    'libs/puni/shared/adapters/src/x.repository.ts',
    "console.error('x');",
    'no-console',
  ],
  ...unscrubbedWrites.map(
    ([shape, path, source]) =>
      [`${shape}, unscrubbed`, path, `${sinks}\n${source}`, 'puni/scrubbed-writes'] as const,
  ),
  [
    'an exported function without JSDoc in a library index',
    'libs/puni/burokrat/check/src/index.ts',
    'export function f(): number {\n  return 1;\n}',
    'jsdoc/require-jsdoc',
  ],
  [
    'a doc comment that repeats its name',
    `${check}/x.ts`,
    '/** The settings. */\nexport const settings = 1;',
    'jsdoc/informative-docs',
  ],
  [
    'a local export list in a library file',
    `${check}/x.ts`,
    'const a = 1;\nexport { a };',
    'no-restricted-syntax',
  ],
  [
    'a local export list in a rule',
    `${check}/x.rule.ts`,
    'const a = 1;\nexport { a };',
    'no-restricted-syntax',
  ],
  [
    'a local export list in the app',
    'apps/puni/cli/src/main.ts',
    'const a = 1;\nexport { a };',
    'no-restricted-syntax',
  ],
  [
    'an acronym in capitals in a declared name',
    `${check}/x.test.ts`,
    'const parseJSON = 1;\nvoid parseJSON;',
    'no-restricted-syntax',
  ],
  [
    'a two-letter acronym ending a declared name',
    `${check}/x.test.ts`,
    'const userID = 1;\nvoid userID;',
    'no-restricted-syntax',
  ],
  [
    'a test using toThrow',
    `${check}/x.test.ts`,
    'expect(() => 1).toThrow();',
    'no-restricted-syntax',
  ],
  [
    'a test using toThrowError',
    `${check}/x.test.ts`,
    'expect(() => 1).toThrowError();',
    'no-restricted-syntax',
  ],
  [
    'a feature setting a timeout',
    `${check}/x.feature.ts`,
    'setTimeout(() => undefined, 1);',
    'no-restricted-globals',
  ],
  [
    'domain setting an interval',
    `${check}/x.ts`,
    'setInterval(() => undefined, 1);',
    'no-restricted-globals',
  ],
  [
    'a rule reaching a timer through globalThis',
    `${check}/x.rule.ts`,
    'globalThis.setTimeout(() => undefined, 1);',
    'no-restricted-properties',
  ],
  [
    'a resource drawing a random UUID',
    `${check}/x.resource.ts`,
    'export const a = crypto.randomUUID();',
    'no-restricted-properties',
  ],
  [
    'domain drawing Math.random',
    `${check}/x.ts`,
    'export const a = Math.random();',
    'no-restricted-properties',
  ],
  [
    'wiring reaching crypto through globalThis',
    `${check}/group.ts`,
    'export const a = globalThis.crypto;',
    'no-restricted-properties',
  ],
  [
    'a catch clause that returns undefined for its error',
    `${check}/x.ts`,
    'export function f(g: () => number): number | undefined {\n  try {\n    return g();\n  } catch {\n    return undefined;\n  }\n}',
    'puni/no-swallowed-failure',
  ],
  [
    'a catch clause that names its error but returns an empty list unread',
    `${check}/x.ts`,
    'export function f(g: () => number[]): number[] {\n  try {\n    return g();\n  } catch (cause) {\n    return [];\n  }\n}',
    'puni/no-swallowed-failure',
  ],
  [
    'a .catch handler that returns undefined',
    `${check}/x.ts`,
    'export const a = Promise.reject(new Error()).catch(() => undefined);',
    'puni/no-swallowed-failure',
  ],
  [
    'a .catch handler with an empty body',
    'apps/puni/cli/src/x.ts',
    'export const a = Promise.resolve(1).catch(() => {});',
    'puni/no-swallowed-failure',
  ],
  [
    'a .then rejection handler that returns false',
    `${check}/x.repository.ts`,
    'export const a = Promise.resolve(true).then((ok) => ok, () => false);',
    'puni/no-swallowed-failure',
  ],
  [
    'a bare Error in a library file',
    `${check}/x.ts`,
    "throw new Error('x');",
    'puni/named-failure',
  ],
  [
    'a bare TypeError in a repository',
    'libs/puni/shared/adapters/src/x.repository.ts',
    "throw new TypeError('x');",
    'puni/named-failure',
  ],
  [
    'an Error called without new in the app',
    'apps/puni/cli/src/x.ts',
    "throw Error('x');",
    'puni/named-failure',
  ],
  [
    'an AggregateError in a library file',
    `${check}/x.feature.ts`,
    "throw new AggregateError([], 'x');",
    'puni/named-failure',
  ],
  [
    'a bare Error reached through globalThis',
    `${check}/x.ts`,
    "throw new globalThis.Error('x');",
    'puni/named-failure',
  ],
  [
    'an empty catch clause with a comment',
    `${check}/x.ts`,
    'declare function g(): void;\ntry {\n  g();\n} catch {\n  // nothing to do\n}',
    'puni/no-swallowed-failure',
  ],
  [
    'a catch clause that sets a default instead of returning one',
    `${check}/x.ts`,
    'declare function g(): number;\nlet a: number | undefined;\ntry {\n  a = g();\n} catch {\n  a = undefined;\n}\nexport const b = a;',
    'puni/no-swallowed-failure',
  ],
  [
    'a catch clause that returns a default through as',
    `${check}/x.ts`,
    'export function f(g: () => number): unknown {\n  try {\n    return g();\n  } catch {\n    return undefined as unknown;\n  }\n}',
    'puni/no-swallowed-failure',
  ],
  [
    'a .catch handler named by a function of the file that reads nothing',
    `${check}/x.ts`,
    'const noop = (): undefined => undefined;\nexport const a = Promise.resolve(1).catch(noop);',
    'puni/no-swallowed-failure',
  ],
  [
    'a .catch handler that calls something else',
    `${check}/x.ts`,
    'declare function noop(): void;\nexport const a = Promise.resolve(1).catch(() => {\n  noop();\n});',
    'puni/no-swallowed-failure',
  ],
  [
    'a catch handler reached by a computed name',
    `${check}/x.ts`,
    "export const a = Promise.resolve(1)['catch'](() => 2);",
    'puni/no-swallowed-failure',
  ],
  [
    'a class of a library that extends Error',
    `${check}/x.ts`,
    '/** Thrown. */\nexport class PuniA extends Error {}',
    'puni/named-failure',
  ],
  [
    'a class of a test that extends Error',
    `${check}/x.test.ts`,
    'export class A extends Error {}',
    'puni/named-failure',
  ],
  [
    'a bare Error in a failures.ts',
    `${check}/failures.ts`,
    "/** Kept by its message alone. */\nexport const a = new Error('x');",
    'puni/named-failure',
  ],
  [
    "globalThis['Error'] constructed",
    `${check}/x.ts`,
    "throw new globalThis['Error']('x');",
    'puni/named-failure',
  ],
  [
    'a DOMException constructed',
    `${check}/x.ts`,
    "throw new DOMException('x');",
    'puni/named-failure',
  ],
  [
    'Reflect.construct of Error',
    `${check}/x.ts`,
    "throw Reflect.construct(Error, ['x']);",
    'puni/named-failure',
  ],
  [
    'an abort whose reason is text',
    `${check}/x.ts`,
    "new AbortController().abort('stopped');",
    'puni/named-failure',
  ],
  [
    'domain making a timeout signal',
    `${check}/x.ts`,
    'export const a = AbortSignal.timeout(1);',
    'no-restricted-properties',
  ],
  [
    'a caught value tested against Error',
    `${check}/x.ts`,
    'declare function g(): void;\ntry {\n  g();\n} catch (cause) {\n  if (!(cause instanceof Error)) throw cause;\n}',
    'puni/caught-through-failures',
  ],
  [
    'a caught value tested against SyntaxError through an alias',
    `${check}/x.ts`,
    'declare function g(): void;\ntry {\n  g();\n} catch (cause) {\n  const kept = cause;\n  if (!(kept instanceof SyntaxError)) throw kept;\n}',
    'puni/caught-through-failures',
  ],
  [
    'a caught value made text with String',
    `${check}/x.ts`,
    'export const a = Promise.reject(new Error()).catch((cause: unknown) => String(cause));',
    'puni/caught-through-failures',
  ],
  [
    'a caught value in a template literal',
    'apps/puni/cli/src/x.ts',
    'declare function g(): void;\ndeclare function log(text: string): void;\ntry {\n  g();\n} catch (cause) {\n  log(`failed: ${cause}`);\n  throw cause;\n}',
    'puni/caught-through-failures',
  ],
  [
    'a caught value made JSON by hand',
    `${check}/x.ts`,
    'declare function g(): void;\ndeclare function log(text: string): void;\ntry {\n  g();\n} catch (cause) {\n  log(JSON.stringify(cause));\n  throw cause;\n}',
    'puni/caught-through-failures',
  ],
  [
    'a caught value joined to a string',
    `${check}/x.ts`,
    "declare function g(): void;\ndeclare function log(text: string): void;\ntry {\n  g();\n} catch (cause) {\n  log('failed: ' + cause);\n  throw cause;\n}",
    'puni/caught-through-failures',
  ],
  [
    'application-exception imported outside a failures.ts',
    `${check}/x.ts`,
    "import { defineException } from 'application-exception';\n\n/** Defined here. */\nexport const a = defineException;",
    'puni/failure-library-imports',
  ],
  [
    'caught-object-report-json imported in a failures.ts',
    `${check}/failures.ts`,
    "import { makeCaughtObjectReport } from 'caught-object-report-json';\n\n/** Read here. */\nexport const a = makeCaughtObjectReport;",
    'puni/failure-library-imports',
  ],
  [
    'caught-object-report-json imported in a test',
    `${check}/x.test.ts`,
    "import { makeCaughtObjectReport } from 'caught-object-report-json';\n\nexport const a = makeCaughtObjectReport;",
    'puni/failure-library-imports',
  ],
  [
    'a bare boolean among other arguments',
    `${check}/x.ts`,
    'declare function f(a: number, b: boolean): void;\nf(1, true);',
    'no-restricted-syntax',
  ],
  [
    'a bare boolean among other arguments of a library file',
    `${check}/x.feature.ts`,
    'declare function f(a: boolean, b: number): void;\nf(false, 1);',
    'no-restricted-syntax',
  ],
  [
    "a number a command file's print returns",
    `${check}/x.command.ts`,
    'export const binding = {\n  print(): number {\n    return 1;\n  },\n};',
    'puni/exit-code-from-table',
  ],
  [
    'a number a function typed an exit code returns as a branch',
    `${check}/x.ts`,
    'type PuniCommandExitCode = number;\n/** Says. */\nexport const f = (ok: boolean): PuniCommandExitCode => (ok ? 0 : 2);',
    'puni/exit-code-from-table',
  ],
  [
    'a number an async function typed an exit code returns',
    `${check}/x.ts`,
    'type PuniCommandExitCode = number;\n/** Says. */\nexport async function f(): Promise<PuniCommandExitCode> {\n  await Promise.resolve();\n  return 3;\n}',
    'puni/exit-code-from-table',
  ],
];

const allowed: readonly (readonly [string, string, string])[] = [
  ['an acronym written as a word', `${check}/x.test.ts`, 'const parseJson = 1;\nvoid parseJson;'],
  ['a constant in capitals', `${check}/x.test.ts`, 'const MAX_RETRIES = 1;\nvoid MAX_RETRIES;'],
  [
    'a third-party name referenced',
    `${check}/x.test.ts`,
    'const encode = encodeURIComponent;\nvoid encode;',
  ],
  [
    'a key another API fixes',
    `${check}/x.test.ts`,
    'const options = { baseURL: "x", toJSON: () => 1 };\nvoid options;',
  ],
  [
    "a child's exit code passed through",
    `${check}/x.ts`,
    'type PuniCommandExitCode = number;\n/** Says. */\nexport const f = (child: { code: number }): PuniCommandExitCode => child.code;',
  ],
  ['a test over 400 lines', `${check}/x.test.ts`, longFile.join('\n')],
  [
    'domain constructing a given date',
    `${check}/x.ts`,
    '/** In milliseconds. */\nexport const a = new Date(0);',
  ],
  [
    'a command constructing a given date',
    `${check}/x.command.ts`,
    '/** In milliseconds. */\nexport const a = new Date(0);',
  ],
  ['a test writing to the console', `${check}/x.test.ts`, "console.log('x');"],
  ['the app writing to the console', 'apps/puni/cli/src/main.ts', "console.log('x');"],
  [
    'a repository reading the clock',
    'libs/puni/shared/adapters/src/x.repository.ts',
    '/** In milliseconds. */\nexport const a = Date.now();',
  ],
  ['a re-export from another module', `${check}/x.ts`, "export { a } from './y';"],
  [
    'an exported function without JSDoc',
    `${check}/x.ts`,
    'export function f(): number {\n  return 1;\n}',
  ],
  ['an app export without JSDoc', 'apps/puni/cli/src/main.ts', 'export const a = 1;'],
  [
    'an exported declaration of a test without JSDoc',
    `${check}/x.test-host.ts`,
    'export function f(): number {\n  return 1;\n}',
  ],
  [
    'an unexported declaration without JSDoc',
    `${check}/x.ts`,
    'function f(): number {\n  return 1;\n}\n/** Never zero. */\nexport function g(): number {\n  return f();\n}',
  ],
  [
    'a described disable directive that disables a problem',
    `${check}/x.ts`,
    '// eslint-disable-next-line no-debugger -- the probe stops here\ndebugger;',
  ],
  ['a boolean as the only argument', `${check}/x.ts`, 'export const a = Promise.resolve(true);'],
  [
    'a named boolean option',
    `${check}/x.ts`,
    'declare function f(a: number, b: { readonly force: boolean }): void;\nf(1, { force: true });',
  ],
  [
    "Optique's withDefault and TypeScript's createSourceFile",
    `${check}/x.ts`,
    "declare function withDefault(a: number, b: boolean): void;\ndeclare const ts: { createSourceFile(a: string, b: boolean): void };\nwithDefault(1, false);\nts.createSourceFile('x', false);",
  ],
  ['a bare boolean among arguments in a test', `${check}/x.test.ts`, 'expect(1).toBe(1, true);'],
  [
    'a repository setting a timeout and drawing a random UUID',
    'libs/puni/shared/adapters/src/x.repository.ts',
    'setTimeout(() => undefined, 1);\n/** Unique per call. */\nexport const a = crypto.randomUUID();',
  ],
  ...scrubbedWrites.map(
    ([shape, path, source]) =>
      [
        `${shape}, scrubbed`,
        path,
        `import { ${source.includes('corj') ? 'corj' : 'scrubbedFields'} } from '@puni-monorepo/shared-failures';\n${sinks}\n${source}`,
      ] as const,
  ),
  ['a test setting a timeout', `${check}/x.test.ts`, 'setTimeout(() => undefined, 1);'],
  [
    'a catch clause that narrows on its error before returning undefined',
    `${check}/x.ts`,
    'declare function isSyntaxError(cause: unknown): boolean;\nexport function f(g: () => number): number | undefined {\n  try {\n    return g();\n  } catch (cause) {\n    if (isSyntaxError(cause)) return undefined;\n    throw cause;\n  }\n}',
  ],
  [
    'a catch clause that describes its error in what it returns',
    `${check}/x.ts`,
    'declare function describe(cause: unknown): string;\nexport function f(g: () => number): number | string {\n  try {\n    return g();\n  } catch (cause) {\n    return describe(cause);\n  }\n}',
  ],
  [
    'a .catch handler that keeps its error',
    `${check}/x.ts`,
    'declare const kept: unknown[];\nexport const a = Promise.resolve(1).catch((cause: unknown) => {\n  kept.push(cause);\n});',
  ],
  [
    'a test swallowing an error',
    `${check}/x.test.ts`,
    'void Promise.resolve(1).catch(() => undefined);',
  ],
  [
    'a bare Error in the failures library',
    'libs/puni/shared/failures/src/x.ts',
    "/** Kept by its message alone. */\nexport const a = new Error('x');",
  ],
  ['a bare Error in a test', `${check}/x.test.ts`, "throw new Error('x');"],
  [
    'a caught value passed on, rethrown, or told apart from a named failure',
    `${check}/x.ts`,
    'declare function g(): void;\ndeclare class PuniA {\n  readonly kind: number;\n}\ndeclare function keep(cause: unknown): void;\ntry {\n  g();\n} catch (cause) {\n  if (cause instanceof PuniA) keep(cause);\n  throw cause;\n}',
  ],
  [
    'application-exception imported in a failures.ts',
    `${check}/failures.ts`,
    "import { defineException } from 'application-exception';\n\n/** Defined here. */\nexport const PuniA = defineException({ tag: 'a', message: 'a' });",
  ],
  [
    'caught-object-report-json imported in the failures library',
    'libs/puni/shared/failures/src/x.ts',
    "import { makeCaughtObjectReport } from 'caught-object-report-json';\n\n/** Read here. */\nexport const a = makeCaughtObjectReport;",
  ],
  [
    'a class of the failures library that extends Error',
    'libs/puni/shared/failures/src/x.ts',
    '/** Thrown. */\nexport class PuniA extends Error {}',
  ],
  [
    'a class of its own named Error',
    `${check}/x.ts`,
    "class Error {\n  constructor(readonly text: string) {}\n}\n/** Not the global one. */\nexport const a = new Error('x');",
  ],
];

describe('[p20] the repository lint rules', () => {
  test.each(refused)('%s is refused', async (_name, path, source, rule) => {
    expect(await lintRules(path, source)).toContain(rule);
  });

  test.each(allowed)('%s is allowed', async (_name, path, source) => {
    expect(await lintRules(path, source)).toEqual([]);
  });
});

/**
 * The repository's ESLint configuration with type information: a virtual file under the probe
 * name gets the default project, as a file on disk gets its library's.
 */
const typedEslint = new ESLint({
  cwd: root,
  overrideConfig: [
    {
      files: ['**/*.ts'],
      languageOptions: {
        parserOptions: {
          projectService: {
            allowDefaultProject: [`${check}/probe-*.ts`],
            defaultProject: 'tsconfig.base.json',
          },
          tsconfigRootDir: root,
        },
      },
    },
  ],
});

async function lintTyped(path: string, source: string): Promise<string[]> {
  const [report] = await typedEslint.lintText(`${source}\n`, { filePath: join(root, path) });
  return (report?.messages ?? []).map((entry) => entry.ruleId ?? `fatal: ${entry.message}`);
}

describe('[p20] the type-checked lint rules', () => {
  const assertion = "/** Parsed once. */\nexport const a = JSON.parse('{}') as { a: number };";

  test('an unchecked type assertion in production code is refused', async () => {
    expect(await lintTyped(`${check}/probe-x.ts`, assertion)).toEqual([
      '@typescript-eslint/no-unsafe-type-assertion',
    ]);
  });

  test('an unchecked type assertion in a test is allowed', async () => {
    expect(await lintTyped(`${check}/probe-x.test.ts`, assertion)).toEqual([]);
  });

  const switchOver = (cases: string) =>
    `/** Two kinds. */\nexport type PuniKind = 'a' | 'b';\n/** One kind each. */\nexport function f(kind: PuniKind): number {\n  switch (kind) {\n${cases}\n  }\n}`;

  test('a switch over a union that leaves a member to its default is refused', async () => {
    expect(
      await lintTyped(
        `${check}/probe-x.ts`,
        switchOver("    case 'a':\n      return 1;\n    default:\n      return 2;"),
      ),
    ).toEqual(['@typescript-eslint/switch-exhaustiveness-check']);
  });

  test('a switch over a union that names every member is allowed', async () => {
    expect(
      await lintTyped(
        `${check}/probe-x.ts`,
        switchOver("    case 'a':\n      return 1;\n    case 'b':\n      return 2;"),
      ),
    ).toEqual([]);
  });

  const probe = `${check}/probe-x.ts`;

  test('throwing what is not an Error is refused', async () => {
    expect(await lintTyped(probe, "export function f(): never {\n  throw 'x';\n}")).toContain(
      '@typescript-eslint/only-throw-error',
    );
  });

  test.each([
    [
      'a catch clause that throws through a function that never returns',
      'declare function refuse(): never;\nexport function f(g: () => number): number {\n  try {\n    return g();\n  } catch {\n    return refuse();\n  }\n}',
    ],
  ])('%s is allowed', async (_name, source) => {
    expect(await lintTyped(probe, source)).toEqual([]);
  });

  test.each([
    [
      'an alias of Error constructed',
      "const F = Error;\nexport const a = new F('x');",
      'puni/named-failure',
    ],
    [
      'Error taken from globalThis by destructuring',
      "const { Error: E } = globalThis;\nexport const a = new E('x');",
      'puni/named-failure',
    ],
    [
      'a class extending an alias of Error',
      'const F = Error;\n/** Thrown. */\nexport class PuniA extends F {}',
      'puni/named-failure',
    ],
    [
      'a timer reached through an alias of globalThis',
      'const g = globalThis;\ng.setTimeout(() => undefined, 1);',
      'puni/host-through-ports',
    ],
    [
      'a random UUID drawn through an alias of crypto',
      'const c = crypto;\nexport const a = c.randomUUID();',
      'puni/host-through-ports',
    ],
    [
      'a .catch handler whose type takes no argument',
      'declare const noop: () => void;\nexport const a = Promise.resolve(1).catch(noop);',
      'puni/no-swallowed-failure',
    ],
  ])('%s is refused', async (_name, source, rule) => {
    expect(await lintTyped(probe, source)).toContain(rule);
  });
});

describe('[p20] the lint rules that back a principle', () => {
  test.each(Object.keys(lintRuleBacking))('%s judges library code', async (rule) => {
    const config = (await typedEslint.calculateConfigForFile(join(root, `${check}/x.ts`))) as {
      rules?: Record<string, unknown>;
    };
    expect([rule, [config.rules?.[rule]].flat()[0]]).toEqual([rule, 2]);
  });
});

/** The tags the module-boundary rule lets a file at `path` tagged `source` import. */
async function readAllowedTags(path: string, source: string): Promise<readonly string[]> {
  const config: unknown = await eslint.calculateConfigForFile(join(root, path));
  const rules = (config as { rules?: Record<string, unknown> }).rules ?? {};
  const [, options] = (rules['@nx/enforce-module-boundaries'] ?? []) as [
    unknown,
    { depConstraints: { sourceTag: string; onlyDependOnLibsWithTags: string[] }[] },
  ];
  return options.depConstraints
    .filter(({ sourceTag }) => sourceTag === source)
    .flatMap(({ onlyDependOnLibsWithTags }) => onlyDependOnLibsWithTags);
}

/**
 * A plugin is the tech-specific side of a shared interface: only the app, which composes it, and
 * tests may import it, so no core library comes to depend on a tool. The rule itself needs the
 * Nx project graph, which `nx run <project>:lint` gives; this pins what it is configured with.
 */
describe('[p20] the plugin boundary', () => {
  test('a group or shared library may not import a plugin; its tests may', async () => {
    for (const tag of ['type:group', 'type:shared']) {
      expect(await readAllowedTags(`${check}/x.ts`, tag)).not.toContain('type:plugin');
      expect(await readAllowedTags(`${check}/x.test.ts`, tag)).toContain('type:plugin');
    }
  });

  test('a plugin imports only shared libraries, and the app anything', async () => {
    expect(await readAllowedTags('libs/puni/shared/nx/src/x.ts', 'type:plugin')).toEqual([
      'type:shared',
    ]);
    expect(await readAllowedTags('apps/puni/cli/src/x.ts', 'scope:app')).toEqual(['*']);
  });

  test.each([
    ['a shared library', 'libs/puni/shared/checkout/src/x.ts', "import ts from 'typescript';"],
    ['a group', `${check}/x.ts`, "import type ts from 'typescript';"],
    ['a test', `${check}/x.test.ts`, "import { version } from '@typescript/old';"],
    ['the app', 'apps/puni/cli/src/x.ts', "import ts from 'typescript';"],
    ['a root test', 'tests/x.test.ts', "import ts from 'typescript';"],
  ])('%s importing the TypeScript compiler is refused', async (_name, path, source) => {
    expect(await lintRules(path, `${source}\nexport {};`)).toContain(
      '@typescript-eslint/no-restricted-imports',
    );
  });

  test('only a plugin that loads its tool registers a repository in its module.ts', async () => {
    const source =
      "import { createX } from './x.repository';\n\n/** Shared by every caller. */\nexport const a = createX;";
    expect(await lintRules('libs/puni/shared/typescript/src/module.ts', source)).not.toContain(
      'no-restricted-imports',
    );
    expect(await lintRules('libs/puni/shared/nx/src/module.ts', source)).toContain(
      'no-restricted-imports',
    );
  });

  test('a plugin library may import the TypeScript compiler', async () => {
    expect(
      await lintRules(
        'libs/puni/shared/typescript/src/x.ts',
        "import type ts from 'typescript';\n\n/** Loaded at run time. */\nexport type A = typeof ts;",
      ),
    ).not.toContain('@typescript-eslint/no-restricted-imports');
  });

  test('the libraries free to import the compiler are those tagged type:plugin', async () => {
    const plugins: string[] = [];
    for (const path of new Bun.Glob('libs/**/project.json').scanSync({ cwd: root })) {
      const project = (await Bun.file(join(root, path)).json()) as { tags?: string[] };
      if (project.tags?.includes('type:plugin') === true)
        plugins.push(path.replace('/project.json', ''));
    }
    for (const library of plugins) {
      const config = (await eslint.calculateConfigForFile(join(root, library, 'src/x.ts'))) as {
        rules?: Record<string, unknown>;
      };
      expect([library, config.rules?.['@typescript-eslint/no-restricted-imports']]).toEqual([
        library,
        undefined,
      ]);
    }
    expect(plugins.sort()).toEqual(['libs/puni/shared/nx', 'libs/puni/shared/typescript']);
  });

  test.each(['nx', 'typescript'])('the %s library is a plugin', async (name) => {
    const project: unknown = await Bun.file(
      join(root, `libs/puni/shared/${name}/project.json`),
    ).json();
    expect((project as { tags: string[] }).tags).toEqual(['scope:shared', 'type:plugin']);
  });
});

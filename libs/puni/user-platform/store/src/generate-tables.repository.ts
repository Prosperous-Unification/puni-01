import { fileURLToPath } from 'node:url';
import type { BetterAuthOptions } from 'better-auth';
import { type DBFieldAttribute, getSchema } from 'better-auth/db';
import {
  authSchemaOptions,
  conditionalUniqueIndexes,
  type PuniConditionalUniqueIndex,
} from './auth-schema';
import { PuniTablesNotFormatted } from './failures';

type Dialect = 'sqlite' | 'postgres';
type Table = ReturnType<typeof getSchema>[string];

/** The SCIM plugin starts only with a secret of this length, which shapes no table. */
const placeholder = 'x'.repeat(32);

const dialects = {
  sqlite: {
    path: fileURLToPath(new URL('tables/sqlite.ts', import.meta.url)),
    library: 'drizzle-orm/sqlite-core',
    tableFunction: 'sqliteTable',
    preamble: '',
  },
  postgres: {
    path: fileURLToPath(new URL('tables/postgres.ts', import.meta.url)),
    library: 'drizzle-orm/pg-core',
    tableFunction: 'puniAuth.table',
    preamble: "export const puniAuth = pgSchema('puni_auth');",
  },
} as const;

const drizzleFunctions = [
  ...['bigint', 'boolean', 'index', 'integer', 'jsonb', 'pgSchema'],
  ...['sqliteTable', 'text', 'timestamp', 'uniqueIndex'],
];

/** What the max-lines lint rule allows of lines that are not blank. */
const lineLimit = 400;
const lineLimitLift =
  '/* eslint-disable max-lines -- generated whole by generate-tables.repository.ts */';

/** better-auth gives SQLite its lists and JSON as text, which a JSON column would encode again. */
function isSqliteText({ type }: DBFieldAttribute): boolean {
  return type === 'json' || type === 'string[]' || type === 'number[]';
}

function columnType(dialect: Dialect, name: string, field: DBFieldAttribute): string {
  const { type } = field;
  if (type === 'string' || Array.isArray(type)) return `text('${name}')`;
  if (dialect === 'sqlite') {
    if (isSqliteText(field)) return `text('${name}')`;
    if (type === 'boolean') return `integer('${name}', { mode: 'boolean' })`;
    if (type === 'date') return `integer('${name}', { mode: 'timestamp_ms' })`;
    return `integer('${name}')`;
  }
  switch (type) {
    case 'number':
      return field.bigint === true ? `bigint('${name}', { mode: 'number' })` : `integer('${name}')`;
    case 'boolean':
      return `boolean('${name}')`;
    case 'date':
      return `timestamp('${name}', { withTimezone: true })`;
    case 'json':
      return `jsonb('${name}')`;
    case 'string[]':
      return `text('${name}').array()`;
    case 'number[]':
      return `integer('${name}').array()`;
  }
}

function columnText(
  dialect: Dialect,
  table: string,
  name: string,
  field: DBFieldAttribute,
): string {
  const { defaultValue, references, required, unique } = field;
  const parts = [columnType(dialect, name, field)];
  if (required !== false) parts.push('notNull()');
  // better-auth calls a function for its value with each row it writes, which no column default does.
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== 'function') {
    const value =
      dialect === 'sqlite' && isSqliteText(field) ? JSON.stringify(defaultValue) : defaultValue;
    parts.push(`default(${JSON.stringify(value)})`);
  }
  // A constraint, as drizzle-kit makes an index only after the foreign keys that need it.
  if (unique === true) parts.push(`unique('${table}_${name}_uidx')`);
  if (references !== undefined) {
    const { model, field: target, onDelete = 'cascade' } = references;
    parts.push(`references(() => ${model}.${target}, { onDelete: '${onDelete}' })`);
  }
  return `${name}: ${parts.join('.')}`;
}

const conditionalIndexes: Readonly<Record<string, readonly PuniConditionalUniqueIndex[]>> =
  conditionalUniqueIndexes;

function conditionalIndexText({ name, columns, where = [] }: PuniConditionalUniqueIndex): string {
  const on = columns.map((key) => `table.${key}`).join(', ');
  // Literals, since drizzle-kit writes a comparison's value as a parameter, which no index can have.
  const conditions = where.map(([key, value]) => `\${table.${key}} = '${value}'`);
  const condition = conditions.length === 0 ? '' : `.where(sql\`${conditions.join(' and ')}\`)`;
  return `uniqueIndex('${name}').on(${on})${condition}`;
}

function tableText(dialect: Dialect, name: string, { fields, indexes = [] }: Table): string {
  const columns = Object.entries(fields).map(([key, field]) =>
    columnText(dialect, name, key, field),
  );
  const made = [
    ...Object.entries(fields)
      .filter(([, { index, unique }]) => index === true && unique !== true)
      .map(([key]) => `index('${name}_${key}_idx').on(table.${key})`),
    ...indexes.map((index) => {
      const on = index.columns.map((key) => `table.${key}`).join(', ');
      return `${index.unique === true ? 'uniqueIndex' : 'index'}('${index.name}').on(${on})`;
    }),
    ...(conditionalIndexes[name] ?? []).map(conditionalIndexText),
  ];
  const body = `{ ${["id: text('id').primaryKey()", ...columns].join(',\n')} }`;
  const extra = made.length === 0 ? '' : `, (table) => [${made.join(',\n')}]`;
  return `export const ${name} = ${dialects[dialect].tableFunction}('${name}', ${body}${extra});`;
}

async function formattedText(path: string, text: string): Promise<string> {
  const child = Bun.spawn(['bun', 'fmt', `--stdin-filepath=${path}`], {
    stdin: new Blob([text]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [formatted, reason, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new PuniTablesNotFormatted({ details: { path, reason } });
  return formatted;
}

/**
 * The text of the dialect's file in `tables/`, which `bun
 * libs/puni/user-platform/store/src/generate-tables.repository.ts` writes. Each table is exported
 * under its name in the database, where better-auth's Drizzle adapter looks for it.
 */
export async function generateTables({
  dialect,
  options = authSchemaOptions({ scimCredentialHashSecret: placeholder }),
}: {
  readonly dialect: Dialect;
  readonly options?: BetterAuthOptions;
}): Promise<string> {
  const { path, library, preamble } = dialects[dialect];
  const tables = Object.entries(getSchema(options)).map(([name, schema]) =>
    tableText(dialect, name, schema),
  );
  const body = [preamble, ...tables].join('\n\n');
  const used = drizzleFunctions.filter((name) => new RegExp(`\\b${name}\\(`, 'u').test(body));
  const imports = [
    ...(body.includes('sql`') ? ["import { sql } from 'drizzle-orm';"] : []),
    `import { ${used.join(', ')} } from '${library}';`,
  ].join('\n');
  const formatted = await formattedText(path, `${imports}\n\n${body}`);
  const lines = formatted.split('\n').filter((line) => line.trim() !== '').length;
  if (lines <= lineLimit) return formatted;
  return formatted.replace('\n\n', () => `\n\n${lineLimitLift}\n\n`);
}

if (import.meta.main) {
  for (const dialect of ['sqlite', 'postgres'] as const) {
    await Bun.write(dialects[dialect].path, await generateTables({ dialect }));
  }
}

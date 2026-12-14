import { pgSchema, text as pgText } from 'drizzle-orm/pg-core';
import { sqliteTable, text as sqliteText } from 'drizzle-orm/sqlite-core';

export const userPlatformSchema = pgSchema('puni_auth');

/** A row is one lock and its `id` the lock's key, as every table of better-auth has an `id`. */
export const lockTables = {
  sqlite: sqliteTable('lock_row', { id: sqliteText('id').primaryKey() }),
  postgres: userPlatformSchema.table('lock_row', { id: pgText('id').primaryKey() }),
};

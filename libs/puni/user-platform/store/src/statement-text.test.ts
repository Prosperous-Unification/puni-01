import { describe, expect, test } from 'bun:test';

async function readIsPlainSelect() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { isPlainSelect } = await import('./statement-text');
  return isPlainSelect;
}

describe('[p10] the text of a statement', () => {
  test.each([
    'select "id" from "puni_auth"."note" where "id" = $1 limit $2;',
    '\n SELECT count(*) from note',
    '(select id from note) union (select id from reply)',
    `select 'for update; it''s -- into' as "into /*" from note`,
    'select information, for_update from note',
    'select 1 as intonation, 2 as into_2 from note',
  ])('is a read: %s', async (text) => {
    const isPlainSelect = await readIsPlainSelect();
    expect(isPlainSelect(text)).toBe(true);
  });

  test.each([
    `insert into note (id) values ('select')`,
    'update note set id = $1',
    'with taken as (delete from note returning id) select id from taken',
    'with taken as (select id from note) select id from taken',
    'select id from note for update',
    'select id from note limit 1for no key update',
    'select id from note FOR\n  SHARE skip locked',
    'select id from note for key share',
    'select id into copied from note',
    'select 1into"copied" from note',
    'select 1; delete from note',
    `select 1 -- it's\n; delete from note where id = 'a'`,
    `select 1 /* ' */; delete from note where id = 'a'`,
    `select e'\\'' ; delete from note where id = ' '`,
    `select $$'$$; delete from note where id = ' '`,
    'selected',
    '',
  ])('is taken for a write: %s', async (text) => {
    const isPlainSelect = await readIsPlainSelect();
    expect(isPlainSelect(text)).toBe(false);
  });
});

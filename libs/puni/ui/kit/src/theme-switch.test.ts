import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import * as kit from './index';

/** A stand-in for a page: a root element's attributes and a storage, each a map. */
function makePage(stored: Readonly<Record<string, string>> = {}) {
  const attributes = new Map<string, string>();
  const entries = new Map(Object.entries(stored));
  const root = {
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
  };
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
  return {
    page: { root, storage },
    globals: { document: { documentElement: root }, localStorage: storage },
    read: () => ({
      attributes: Object.fromEntries(attributes),
      stored: Object.fromEntries(entries),
    }),
  };
}

test('[p20] setPuniTheme stores the choice and sets data-theme', () => {
  const { page, read } = makePage();
  kit.setPuniTheme('dark', page);
  expect(read()).toEqual({
    attributes: { 'data-theme': 'dark' },
    stored: { 'puni-theme': 'dark' },
  });
  kit.setPuniTheme('light', page);
  expect(read()).toEqual({
    attributes: { 'data-theme': 'light' },
    stored: { 'puni-theme': 'light' },
  });
  kit.setPuniTheme('system', page);
  expect(read()).toEqual({ attributes: {}, stored: {} });
});

test('[p20] puniThemeScript restores a stored choice', () => {
  for (const theme of ['light', 'dark'] as const) {
    const chosen = makePage();
    kit.setPuniTheme(theme, chosen.page);
    const { stored } = chosen.read();
    const reloaded = makePage(stored);
    runInNewContext(kit.puniThemeScript, reloaded.globals);
    expect([theme, reloaded.read().attributes]).toEqual([theme, { 'data-theme': theme }]);
  }

  const untouched = makePage();
  runInNewContext(kit.puniThemeScript, untouched.globals);
  expect(untouched.read()).toEqual({ attributes: {}, stored: {} });

  const corrupt = makePage({ 'puni-theme': 'blue' });
  throws(() => runInNewContext(kit.puniThemeScript, corrupt.globals), {
    message: 'the stored theme "blue" is neither light nor dark',
  });
  expect(corrupt.read().attributes).toEqual({});
});

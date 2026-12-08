import { describe, expect, test } from 'bun:test';
import ts from '@typescript/old';
import { listNodes } from './doc-comments';
import { listSignatures } from './signatures';

const read = (text: string) => {
  const file = ts.createSourceFile('a.ts', text, ts.ScriptTarget.Latest, false);
  return listSignatures(ts, file, listNodes(ts, file).nodes);
};
const signatureOf = (text: string, name = 'a') =>
  read(text).find((found) => found.name === name)?.signature;

describe('[p20] what a text offers', () => {
  test('is what it exports, in place or in a list, and nothing else', () => {
    const text =
      'export function a() {}\nfunction b() {}\nconst c = 1;\nclass D {}\nexport { b, c as e };';
    expect(read(text).map(({ name }) => name)).toEqual(['a', 'b', 'c']);
  });

  test.each([
    [
      'a body',
      'export function a(x: string): number { return 1; }',
      'export function a(x: string): number { return 2; }',
    ],
    [
      'layout',
      'export function a(x: string, y: number) {}',
      'export function a(\n  x: string,\n  y: number,\n) {}',
    ],
    ['a comment', 'export interface a { x: string }', 'export interface a { /* no */ x: string }'],
    ['a default', 'export function a(x: number = 1) {}', 'export function a(x: number = 2) {}'],
    ['a private member', 'export class a { private x = 1 }', 'export class a { private y = 2 }'],
    ['the value of a constant', 'export const a: number = 1', 'export const a: number = 2'],
    ['a constant of no declared type', 'export const a = 1', "export const a = 'x'"],
    ['a leading bar', 'export type a = 1 | 2', 'export type a =\n  | 1\n  | 2'],
    [
      'the body of an arrow',
      'export const a = (x: string): number => 1',
      'export const a = (x: string): number => 2',
    ],
    [
      'way of taking a parameter apart',
      'export function a({ x }: P): void {}',
      'export function a({ x: z, ...y }: P): void {}',
    ],
  ])('is the same with another %s', (_what, before, after) => {
    expect(signatureOf(before)).toBe(signatureOf(after));
  });

  test.each([
    ['a parameter', 'export function a(x: string) {}', 'export function a(x: number) {}'],
    [
      'a result',
      'export function a(): string { return f(); }',
      'export function a(): number { return f(); }',
    ],
    ['a member', 'export interface a { x: string }', 'export interface a { x: string; y: string }'],
    [
      'a public member',
      'export class a { x(): void {} }',
      'export class a { x(): string { return f(); } }',
    ],
    ['an alias', 'export type a = 1', 'export type a = 1 | 2'],
    ['an enum', 'export enum a { x }', 'export enum a { x, y }'],
    ['the type of a constant', 'export const a: string = f()', 'export const a: number = f()'],
    [
      'a parameter of an arrow',
      'export const a = (x: string) => 1',
      'export const a = (x: number) => 1',
    ],
    [
      'an overload',
      'export function a(x: 1): void;\nexport function a() {}',
      'export function a(x: 2): void;\nexport function a() {}',
    ],
  ])('differs with another %s', (_what, before, after) => {
    expect(signatureOf(before)).not.toBe(signatureOf(after));
  });

  test('holds the documentation of a declaration and of its members', () => {
    const [found] = read('/** One. */\nexport interface a {\n  /** Two. */\n  x: string;\n}');
    expect(found?.doc).toContain('One.');
    expect(found?.doc).toContain('Two.');
  });

  test('holds the same documentation when a member without any is added or removed', () => {
    const [before] = read('/** One. */\nexport interface a {\n  /** Two. */\n  x: string;\n}');
    const [after] = read(
      '/** One. */\nexport interface a {\n  /** Two. */\n  x: string;\n  y: string;\n}',
    );
    expect(after?.doc).toBe(before?.doc);
  });

  test('holds each option of a command, its description as its documentation', () => {
    const text = (kind: string, words: string) =>
      `const p = { x: option('-x', '--x', ${kind}(), { description: message\`${words}\` }) };`;
    const [found] = read(text('string', 'Old.'));
    expect(found).toMatchObject({ name: '-x', doc: 'description: message`Old.`' });
    expect(signatureOf(text('string', 'New.'), '-x')).toBe(found?.signature);
    expect(signatureOf(text('integer', 'Old.'), '-x')).not.toBe(found?.signature);
  });
});

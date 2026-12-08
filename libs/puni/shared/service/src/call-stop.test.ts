import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { type PuniCallStop, unlessStopped } from './call-stop';
import { PuniServiceCallDefective, PuniServiceCallRefused } from './failures';

/** What a capability answers: its result, or why it stopped. */
type Outcome = { readonly kind: 'done'; readonly value: number } | PuniCallStop;

describe('[p20] unlessStopped', () => {
  test('answers an outcome that is no stop as it is', () => {
    const outcome: Outcome = { kind: 'done', value: 7 };
    expect(unlessStopped(outcome)).toEqual({ kind: 'done', value: 7 });
  });

  test('throws a refused outcome as a refused call, with its reason', () => {
    const outcome: Outcome = { kind: 'refused', reason: 'no such node' };
    throws(
      () => unlessStopped(outcome),
      (caught) => caught instanceof PuniServiceCallRefused && caught.message === 'no such node',
    );
  });

  test('throws a defective outcome as a defective call, with its reason', () => {
    const outcome: Outcome = { kind: 'defective', reason: 'the inventory is unreadable' };
    throws(
      () => unlessStopped(outcome),
      (caught) =>
        caught instanceof PuniServiceCallDefective &&
        caught.message === 'the inventory is unreadable',
    );
  });
});

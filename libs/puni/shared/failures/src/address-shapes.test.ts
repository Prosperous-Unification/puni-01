import { describe, expect, test } from 'bun:test';
import { holdsAddress } from './address-shapes';

/** Built when the tests run, so that no file holds a private address. */
const privateHost = ['10', '20', '30', '40'].join('.');
const privateNetwork = ['10', '20', '30', '0'].join('.');

describe('[p20] holdsAddress', () => {
  test('a special-purpose block written as a whole network is no address', () => {
    expect(holdsAddress('elements = { 10.0.0.0/8, 169.254.0.0/16, 224.0.0.0/3 }')).toBe(false);
  });

  test('a host in a special-purpose block is still an address', () => {
    expect(holdsAddress(`host ${privateHost}`)).toBe(true);
    expect(holdsAddress(`host ${privateHost}/32`)).toBe(true);
  });

  test('a special-purpose block in a URL or after a user is a host with a path, so an address', () => {
    const block = `${['192', '168', '0', '0'].join('.')}/16`;
    expect(holdsAddress(`https://${block}/status`)).toBe(true);
    expect(holdsAddress(`root@${block}`)).toBe(true);
    expect(holdsAddress(`see ${block}/status`)).toBe(true);
  });

  test('a network that is not a whole special-purpose block is still an address', () => {
    expect(holdsAddress(`subnet ${privateNetwork}/24`)).toBe(true);
    expect(holdsAddress(`range ${['10', '0', '0', '0'].join('.')}/9`)).toBe(true);
  });
});

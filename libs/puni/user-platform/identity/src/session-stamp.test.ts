import { describe, expect, test } from 'bun:test';
import type { PuniAccountChangePorts } from './index';

const expiresAt = new Date('2026-12-14T06:05:00Z');
const organizations: Readonly<Record<string, string>> = { 'connection-1': 'first' };
const people: Readonly<Record<string, string>> = {
  ada: 'ada@People.example',
  eve: 'eve@elsewhere.example',
  bob: 'bob@other.example',
};
const holders: Readonly<Record<string, string>> = {
  'people.example': 'first',
  'other.example': 'second',
};
/** Who each session is of, and the connection it was made through. */
const sessions: Readonly<Record<string, readonly [string, string?]>> = {
  'of-ada': ['ada', 'connection-1'],
  'of-eve': ['eve', 'connection-1'],
  'of-bob': ['bob', 'connection-1'],
  'of-removed': ['ada', 'connection-9'],
  'of-nobody': ['gone', 'connection-1'],
  'by-password': ['eve'],
};

const ports: PuniAccountChangePorts = {
  sessions: {
    byId: (id) => {
      const [person, ssoConnection] = sessions[id] ?? [];
      return Promise.resolve(
        person === undefined ? undefined : { id, person, expiresAt, ssoConnection },
      );
    },
  },
  ssoConnections: {
    byId: (id) => {
      const organization = organizations[id];
      return Promise.resolve(organization === undefined ? undefined : { id, organization });
    },
  },
  people: {
    byId: (id) => {
      const email = people[id];
      return Promise.resolve(
        email === undefined ? undefined : { id, name: 'Ada', email, emailVerified: true },
      );
    },
  },
  domainClaims: {
    verifiedClaimOf: (domain) => {
      const organization = holders[domain];
      return Promise.resolve(
        organization === undefined
          ? undefined
          : { organization, domain, challenge: 'challenge-1', state: 'verified' },
      );
    },
  },
};

describe('[p10] a session an SSO connection made', () => {
  test.each([
    ['of-eve', 'first', undefined],
    ['of-eve', 'second', 'sso-session-confined'],
    ['of-ada', 'second', 'sso-session-confined'],
    ['of-removed', 'first', 'sso-session-confined'],
    ['by-password', 'second', undefined],
    ['ended', 'first', 'session-required'],
  ])('%s asks for a self grant in %s: %p', async (session, organization, error) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { selfGrantRefusal } = await import('./index');
    expect((await selfGrantRefusal(ports, { session, organization }))?.error).toBe(error);
  });

  test.each([
    ['of-ada', undefined],
    ['of-eve', 'sso-session-confined'],
    ['of-bob', 'sso-session-confined'],
    ['of-removed', 'sso-session-confined'],
    ['of-nobody', 'sso-session-confined'],
    ['by-password', undefined],
    ['ended', 'session-required'],
  ])('%s changes its account: %p', async (session, error) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { accountChangeRefusal } = await import('./index');
    expect((await accountChangeRefusal(ports, session))?.error).toBe(error);
  });
});

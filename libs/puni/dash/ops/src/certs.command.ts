import {
  argument,
  choice,
  constant,
  message,
  multiple,
  object,
  option,
  string,
} from '@optique/core';
import { authorityNames } from './certificates';
import type { PuniOpsCommandBindings } from './contract';

/** `certs ca NAME`: make the certificate authority NAME. */
export const opsCertsCaParser = object({
  kind: constant('dash ops certs ca'),
  authority: argument(choice(authorityNames, { metavar: 'NAME' }), {
    description: message`The authority: platform signs servers' telemetry certificates, sessions the agent host's.`,
  }),
});

/** `certs issue NAME --ca CA --use client|server [--address ADDRESS]...`: issue a certificate. */
export const opsCertsIssueParser = object({
  kind: constant('dash ops certs issue'),
  name: argument(string({ metavar: 'NAME' }), {
    description: message`The node the certificate is for, such as m1plat1.`,
  }),
  authority: option('--ca', choice(authorityNames, { metavar: 'CA' }), {
    description: message`The authority that signs it.`,
  }),
  use: option('--use', choice(['client', 'server'] as const, { metavar: 'USE' }), {
    description: message`client for a node sending telemetry; server for a collector receiving it.`,
  }),
  addresses: multiple(
    option('--address', string({ metavar: 'ADDRESS' }), {
      description: message`An address or name a server certificate serves on; repeat for more.`,
    }),
  ),
});

/** Prints where the certificate and its key are, and returns 0. */
function printMade(
  { certificate, key }: { certificate: string; key: string },
  io: { stdout(text: string): void },
): number {
  io.stdout(`certificate: ${certificate}\nkey: ${key}\n`);
  return 0;
}

/** The `ops certs ca` command: makes the authority and prints where its files are. */
export const opsCertsCaCommandBinding: PuniOpsCommandBindings['dash ops certs ca'] = {
  input: ({ authority }) => ({ authority }),
  print: printMade,
};

/** The `ops certs issue` command: issues the certificate and prints where its files are. */
export const opsCertsIssueCommandBinding: PuniOpsCommandBindings['dash ops certs issue'] = {
  input: ({ name, authority, use, addresses }) => ({ name, authority, use, addresses }),
  print: printMade,
};

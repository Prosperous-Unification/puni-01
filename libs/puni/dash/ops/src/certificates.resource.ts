import { join } from 'node:path';
import type {
  PuniAmbientEnvironment,
  PuniFileSystem,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { mustRun } from './container-images.resource';
import type { PuniAuthorityName, PuniCertificatesResource } from './certificates';
import { nodeNamePattern } from './nodes';

/** What the certificates need from the host. */
export interface PuniCertificatesRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
}

/** How long an authority lasts, in days, and how long a certificate it issues lasts. */
const authorityDays = 3650;
const certificateDays = 397;

/** Whether `address` is an IP address (`IP:` in a certificate) rather than a name (`DNS:`). */
function isIpAddress(address: string): boolean {
  return /^[0-9.]+$/u.test(address) || address.includes(':');
}

/**
 * puni's data directory on this machine: `puni` under `XDG_DATA_HOME`, else under `.local/share`
 * in the home directory `home`. Unlike the cache, nothing here is thrown away.
 */
export function puniDataDirectory(
  variables: Readonly<Record<string, string>>,
  home: string,
): string {
  const xdg = variables['XDG_DATA_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(home, '.local', 'share'), 'puni');
}

/**
 * The {@link PuniCertificatesResource}: certificates under `certs` in {@link puniDataDirectory}, one
 * directory per authority, made with `openssl` on P-256 keys. Directories are `0700` and keys
 * `0600`, so only their owner reads them.
 */
export function createCertificates({
  processRunner,
  fileSystem,
  ambientEnvironment,
}: PuniCertificatesRequirements): PuniCertificatesResource {
  const directory = () =>
    join(puniDataDirectory(ambientEnvironment.variables(), fileSystem.homeDirectory()), 'certs');
  const run = (argv: readonly string[]) => mustRun(processRunner, argv);
  const privateDirectory = (path: string) => run(['install', '-d', '-m', '0700', '--', path]);
  const authorityDirectory = (name: PuniAuthorityName) => join(directory(), name);
  const authorityCertificate = (name: PuniAuthorityName) =>
    join(authorityDirectory(name), 'ca.pem');

  return {
    directory,
    makeAuthority(name) {
      const certificate = authorityCertificate(name);
      const key = join(authorityDirectory(name), 'ca.key');
      if (fileSystem.exists(certificate)) {
        throw new Error(
          `the ${name} authority already exists at ${certificate}; it is never replaced`,
        );
      }
      privateDirectory(directory());
      privateDirectory(authorityDirectory(name));
      run([
        'openssl',
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-nodes',
        '-keyout',
        key,
        '-out',
        certificate,
        '-days',
        String(authorityDays),
        '-subj',
        `/CN=puni ${name} CA`,
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-addext',
        'keyUsage=critical,keyCertSign,cRLSign',
      ]);
      run(['chmod', '0600', '--', key]);
      return { certificate, key };
    },
    issue({ name, authority, use, addresses }) {
      if (!nodeNamePattern.test(name)) {
        throw new Error(`${name} is not a node name: lower-case letters, digits and hyphens`);
      }
      if (use === 'server' && addresses.length === 0) {
        throw new Error(`a server certificate names the addresses it serves on; give --address`);
      }
      const signer = authorityCertificate(authority);
      if (!fileSystem.exists(signer)) {
        throw new Error(
          `the ${authority} authority doesn't exist; make it with: puni dash ops certs ca ${authority}`,
        );
      }
      const issued = join(authorityDirectory(authority), 'issued');
      const certificate = join(issued, `${name}-${use}.pem`);
      const key = join(issued, `${name}-${use}.key`);
      if (fileSystem.exists(certificate)) {
        throw new Error(`${certificate} already exists; it is never replaced`);
      }
      privateDirectory(issued);
      const request = join(issued, `${name}-${use}.csr`);
      const extensions = join(issued, `${name}-${use}.ext`);
      const names = [
        `DNS:${name}`,
        ...addresses.map((address) => (isIpAddress(address) ? `IP:${address}` : `DNS:${address}`)),
      ];
      fileSystem.write(
        extensions,
        `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=${use}Auth\nsubjectAltName=${names.join(',')}\n`,
      );
      try {
        run([
          'openssl',
          'req',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:P-256',
          '-nodes',
          '-keyout',
          key,
          '-out',
          request,
          '-subj',
          `/CN=${name}`,
        ]);
        run(['chmod', '0600', '--', key]);
        run([
          'openssl',
          'x509',
          '-req',
          '-in',
          request,
          '-CA',
          signer,
          '-CAkey',
          join(authorityDirectory(authority), 'ca.key'),
          '-CAcreateserial',
          '-out',
          certificate,
          '-days',
          String(certificateDays),
          '-extfile',
          extensions,
        ]);
      } finally {
        run(['rm', '-f', '--', request, extensions]);
      }
      return { certificate, key };
    },
  };
}

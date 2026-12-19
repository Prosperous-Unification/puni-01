import type {
  PuniAgentCredential,
  PuniAgentToken,
  PuniAuthAnswer,
  PuniDeviceClient,
  PuniDeviceCode,
  PuniDeviceCodeRequest,
  PuniKeyHandle,
  PuniResourceAnswer,
} from '@puni-monorepo/shared-auth-client';
import { runTestCliCommand } from '@puni-monorepo/shared-testing';
import { createAuthServices } from './auth-services.feature';
import type { PuniDashAuthCommandSignatures } from './contract';
import { dashAuthCommandBindings } from './group';

export const defaultDirectory = '/home/agent/.config/puni/auth';
export const thumbprint = 'kt3oXpnnF0R5Dd3Pcz3SgwsP0BZy5d9Fvv8qG5eHhFE';

/** What the in-memory ports answer, in turn where they are asked more than once. */
export interface PuniTestAuthScript {
  readonly deviceCode: PuniAuthAnswer<PuniDeviceCode>;
  readonly redemptions?: readonly PuniAuthAnswer<PuniAgentToken>[];
  readonly resourceAnswer?: PuniAuthAnswer<PuniResourceAnswer>;
  readonly credentials?: Readonly<Record<string, PuniAgentCredential>>;
}

const keyHandle: PuniKeyHandle = {
  alg: 'ES256',
  sign: () => Promise.resolve(new Uint8Array(64)),
  thumbprint: () => Promise.resolve(thumbprint),
  publicJwk: () => Promise.resolve({ kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }),
};

/** `puni dash auth` over in-memory ports, which keep what each was asked. */
export function openAuthCommand(script: PuniTestAuthScript) {
  const seen = {
    keys: [] as string[],
    deviceRequests: [] as { readonly request: PuniDeviceCodeRequest; readonly jkt: string }[],
    redemptions: [] as { readonly client: string; readonly resource: string }[],
    sent: [] as { readonly address: string; readonly json: unknown; readonly token: string }[],
    prompts: [] as string[],
    waits: [] as number[],
  };
  const credentials = new Map(Object.entries(script.credentials ?? {}));
  const redemptions = [...(script.redemptions ?? [])];
  const authDeviceClient: PuniDeviceClient = {
    requestDeviceCode: async (request, key) => {
      seen.deviceRequests.push({ request, jkt: await key.thumbprint() });
      return script.deviceCode;
    },
    redeemDeviceCode: ({ client, resource }) => {
      seen.redemptions.push({ client, resource });
      const next = redemptions.shift();
      if (next === undefined) throw new Error('the script has no more redemptions');
      return Promise.resolve(next);
    },
    sendWithProof: ({ address, json }, token) => {
      seen.sent.push({ address, json, token });
      if (script.resourceAnswer === undefined) throw new Error('the script has no resource answer');
      return Promise.resolve(script.resourceAnswer);
    },
  };
  const services = createAuthServices({
    authDeviceClient,
    authKeyFiles: {
      openKey: (path) => {
        seen.keys.push(path);
        return Promise.resolve({ signer: keyHandle, reference: path });
      },
      openExistingKey: (path) => {
        seen.keys.push(path);
        return Promise.resolve({ signer: keyHandle, reference: path });
      },
    },
    authCredentialFiles: {
      defaultDirectory: () => defaultDirectory,
      writeCredential: (path, credential) => {
        credentials.set(path, credential);
        return Promise.resolve();
      },
      credentialAt: (path) => Promise.resolve(credentials.get(path)),
    },
    authPrompt: {
      show: (text) => {
        seen.prompts.push(text);
      },
    },
    authWaits: {
      waitSeconds: (seconds) => {
        seen.waits.push(seconds);
        return Promise.resolve();
      },
    },
  });
  const tables = { commands: dashAuthCommandBindings, services };
  return {
    seen,
    credentials: () => Object.fromEntries(credentials),
    run: <Path extends keyof PuniDashAuthCommandSignatures>(
      path: Path,
      request: PuniDashAuthCommandSignatures[Path]['request'],
    ) => runTestCliCommand(tables, path, request, '/'),
  };
}

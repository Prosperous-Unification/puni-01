import { type } from 'arktype';
import { APIError, type BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware, isAPIError } from 'better-auth/api';
import { readDeviceRequest } from '@puni-monorepo/user-platform-contracts';
import type { PuniDeviceExtensionRepository } from '@puni-monorepo/user-platform-ports';
import { PuniDeviceExtensionUnwritten } from './failures';

const deviceCodePath = '/device/code';
const isDeviceRequest = ({ path }: { readonly path?: string | undefined }) =>
  path === deviceCodePath;
const answered = type({ device_code: 'string' });

function deviceRequestOf(body: unknown) {
  const { value, problem } = readDeviceRequest(body);
  if (value !== undefined) return value;
  throw new APIError('BAD_REQUEST', { error: 'invalid_request', error_description: problem });
}

/** Beside the code the plugin answered with, never beside a text the request brought. */
export function deviceRequestPluginOf(extensions: () => PuniDeviceExtensionRepository) {
  return {
    id: 'puni-device-requests',
    hooks: {
      before: [
        {
          matcher: isDeviceRequest,
          // Refused before the plugin makes a code that no extension would stand beside.
          handler: createAuthMiddleware((context) => {
            deviceRequestOf(context.body);
            return Promise.resolve();
          }),
        },
      ],
      after: [
        {
          matcher: isDeviceRequest,
          handler: createAuthMiddleware(async (context) => {
            const { returned } = context.context;
            if (isAPIError(returned)) return;
            const made = answered(returned);
            if (made instanceof type.errors)
              throw new PuniDeviceExtensionUnwritten({ details: {} });
            const request = deviceRequestOf(context.body);
            const { body } = context as { readonly body?: { readonly scope?: unknown } };
            const scope = typeof body?.scope === 'string' ? body.scope : '';
            await extensions().add(made.device_code, {
              agent: request.agent,
              newAgentName: request.newAgentName,
              scopes: scope.split(/\s+/u).filter((part) => part !== ''),
              targets: request.targets,
              lifetimeSeconds: request.lifetimeSeconds,
              hostName: request.hostName,
              dpopJkt: request.dpopJkt,
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

import { type } from 'arktype';
import { APIError, type GenericEndpointContext } from 'better-auth';
import { redeemDeviceCode } from 'better-auth/plugins/device-authorization';
import type {
  PuniDeviceCode,
  PuniDeviceCodeRedeemer,
  PuniStoredDeviceCode,
} from '@puni-monorepo/user-platform-ports';
import { PuniDeviceCodeUnreadable } from './failures';

const optionalText = type('string | null | undefined').pipe((text) => text ?? undefined);

// The secrets wrapper hashes the code as the row is written.
const storedCode = type('string').narrow(
  (text, context): text is PuniStoredDeviceCode => text !== '' || context.mustBe('a stored hash'),
);

const storedRow = type({
  deviceCode: storedCode,
  oauthClientId: optionalText,
  userId: optionalText,
  scope: optionalText,
  resources: type('string[] | null | undefined').pipe((texts) => texts ?? []),
});

const refusalBody = type({ error: 'string', error_description: 'string' });

function readDeviceCode(row: unknown): PuniDeviceCode {
  const read = storedRow(row);
  if (read instanceof type.errors) {
    throw new PuniDeviceCodeUnreadable({ details: { problem: read.summary } });
  }
  return {
    storedCode: read.deviceCode,
    client: read.oauthClientId,
    person: read.userId,
    scopes: read.scope?.split(/\s+/u).filter((scope) => scope !== '') ?? [],
    resources: read.resources,
  };
}

/** The device plugin's refusal of a request, which a client branches on; absent for any other. */
function refusalOf(cause: unknown) {
  if (!(cause instanceof APIError) || cause.statusCode !== 400) return undefined;
  const body = refusalBody(cause.body);
  return body instanceof type.errors ? undefined : body;
}

/** The device plugin's polling and one-time claim, which read and write through the outer adapter. */
export function deviceCodesOf(context: GenericEndpointContext): PuniDeviceCodeRedeemer {
  return {
    async redeem(deviceCode, { client, authorize, prepare }) {
      try {
        const { claimedDeviceCode, redemptionContext } = await redeemDeviceCode({
          ctx: context,
          deviceCode,
          authorizeRedemption: (row) => {
            authorize(readDeviceCode(row));
            return { ownershipWhere: { field: 'oauthClientId', value: client }, context: {} };
          },
          prepareRedemption: async (row) => prepare(readDeviceCode(row)),
        });
        return { redeemed: readDeviceCode(claimedDeviceCode), prepared: redemptionContext };
      } catch (cause) {
        const refusal = refusalOf(cause);
        if (refusal === undefined) throw cause;
        return { refusal: { error: refusal.error, error_description: refusal.error_description } };
      }
    },
  };
}

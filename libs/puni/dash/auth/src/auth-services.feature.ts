import { resolve } from 'node:path';
import { type } from 'arktype';
import { decodeJwt, errors } from 'jose';
import {
  type PuniAgentToken,
  type PuniAuthAnswer,
  PuniCredentialFileUnreadable,
  type PuniDeviceCode,
  type PuniKeyFile,
  PuniKeyFileExposed,
  PuniKeyFileMissing,
  PuniKeyFileUnreadable,
  type PuniOAuthRefusal,
} from '@puni-monorepo/shared-auth-client';
import { describeCause } from '@puni-monorepo/shared-failures';
import { defectCall, type PuniServiceTable, refuseCall } from '@puni-monorepo/shared-service';
import type {
  PuniAuthCall,
  PuniAuthCallInput,
  PuniAuthLogin,
  PuniAuthLoginInput,
  PuniDashAuthCommandSignatures,
  PuniDashAuthRequirements,
} from './contract';

const keyFileName = 'agent-key.jwk';
const credentialFileName = 'credential.json';
/** RFC 8628 3.5: each slow_down adds 5 seconds to the interval. */
const slowDownSeconds = 5;

const toolArguments = type('string.json.parse').to('Record<string, unknown>');
const toolAnswer = type({
  'result?': {
    content: type({ type: 'string', 'text?': 'string' }).array(),
    'isError?': 'boolean',
  },
  'error?': { message: 'string' },
});
const resourceRefusal = type({ error: 'string', 'error_description?': 'string' });
/** The id of the one JSON-RPC request a call sends, which its answer carries back. */
const callId = 1;
/** The least status of a resource's own failure, which is not a refusal of the call. */
const firstServerErrorStatus = 500;

const json = type('string.json.parse');

function jsonOf(text: string): unknown {
  const parsed = json(text);
  return parsed instanceof type.errors ? undefined : parsed;
}

/**
 * The JSON-RPC answer to the call in `body`: the body itself where it is one JSON value, else
 * the message with the call's id among the `data` of a text/event-stream answer, which MCP's
 * Streamable HTTP transport may send.
 */
function rpcAnswerOf(body: string): unknown {
  const whole = jsonOf(body);
  if (whole !== undefined) return whole;
  const events = body.split(/\r?\n\r?\n/u).map((event) =>
    event
      .split(/\r?\n/u)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).replace(/^ /u, ''))
      .join('\n'),
  );
  return events
    .map(jsonOf)
    .find(
      (message) =>
        typeof message === 'object' && message !== null && 'id' in message && message.id === callId,
    );
}

/**
 * A key or credential file this machine holds that cannot be used: a local fault its message
 * tells how to repair, which refuses the call.
 */
async function refusingFileFaults<Value>(opened: Promise<Value>): Promise<Value> {
  try {
    return await opened;
  } catch (cause) {
    if (
      cause instanceof PuniKeyFileExposed ||
      cause instanceof PuniKeyFileUnreadable ||
      cause instanceof PuniCredentialFileUnreadable
    ) {
      return refuseCall(describeCause(cause), cause);
    }
    throw cause;
  }
}

/** The answer's value; a refusal ends the call as refused, silence as a defect. */
function valueOf<Value>(
  answer: PuniAuthAnswer<Value>,
  refused: (refusal: PuniOAuthRefusal) => string,
): Value {
  if ('unanswered' in answer) return defectCall(answer.unanswered);
  if ('refusal' in answer) return refuseCall(refused(answer.refusal));
  return answer.value;
}

function namedRefusal(what: string) {
  return ({ error, description }: PuniOAuthRefusal) =>
    `${error}: auth refused ${what}${description === '' ? '' : `: ${description}`}`;
}

/** The one audience of an agent token, which is the resource it was minted for. */
function audienceOf(token: string, credentialPath: string): string {
  try {
    const { aud } = decodeJwt(token);
    if (typeof aud === 'string') return aud;
  } catch (cause) {
    if (!(cause instanceof errors.JWTInvalid)) throw cause;
  }
  return refuseCall(
    `the token in ${credentialPath} names no one resource; sign in again with puni dash auth login`,
  );
}

export function createAuthServices({
  authDeviceClient,
  authKeyFiles,
  authCredentialFiles,
  authPrompt,
  authWaits,
}: PuniDashAuthRequirements): PuniServiceTable<PuniDashAuthCommandSignatures> {
  /** Absolute, so that the key reference a credential stores names one file from anywhere. */
  const pathsIn = (directory: string | undefined) => {
    const chosen = resolve(directory ?? authCredentialFiles.defaultDirectory());
    return {
      keyPath: resolve(chosen, keyFileName),
      credentialPath: resolve(chosen, credentialFileName),
    };
  };

  /**
   * Polls at the interval auth names, slower on each slow_down, until the code is redeemed. An
   * auth that is not reached is asked again, also slower (RFC 8628 3.5), until the code expires.
   */
  const redeemWhenApproved = async (
    input: PuniAuthLoginInput,
    { code, key }: { readonly code: PuniDeviceCode; readonly key: PuniKeyFile },
    {
      intervalSeconds,
      waitedSeconds,
      unreached,
    }: { intervalSeconds: number; waitedSeconds: number; unreached?: string },
  ): Promise<PuniAgentToken> => {
    if (waitedSeconds >= code.expiresInSeconds) {
      if (unreached !== undefined) {
        return defectCall(
          `${unreached}; auth was not reached before the device code expired in ${String(code.expiresInSeconds)} seconds; nothing was stored`,
        );
      }
      return refuseCall(
        `expired_token: no one approved the device request in ${String(code.expiresInSeconds)} seconds; nothing was stored`,
      );
    }
    await authWaits.waitSeconds(intervalSeconds);
    const answer = await authDeviceClient.redeemDeviceCode(
      { code, client: input.client, resource: input.resource },
      key.signer,
    );
    const waited = { intervalSeconds, waitedSeconds: waitedSeconds + intervalSeconds };
    if ('unanswered' in answer && answer.unreached === true) {
      const slower = { ...waited, intervalSeconds: intervalSeconds + slowDownSeconds };
      return redeemWhenApproved(input, { code, key }, { ...slower, unreached: answer.unanswered });
    }
    if ('refusal' in answer) {
      const { error } = answer.refusal;
      if (error === 'authorization_pending')
        return redeemWhenApproved(input, { code, key }, waited);
      if (error === 'slow_down') {
        const slower = { ...waited, intervalSeconds: intervalSeconds + slowDownSeconds };
        return redeemWhenApproved(input, { code, key }, slower);
      }
      if (error === 'access_denied') {
        return refuseCall(
          'access_denied: the device request was denied at auth; nothing was stored',
        );
      }
      if (error === 'expired_token') {
        return refuseCall(
          'expired_token: the device code expired before it was approved; nothing was stored',
        );
      }
    }
    return valueOf(answer, namedRefusal('the device code'));
  };

  /** The key a credential names, which a call never makes: a new key would not match the token. */
  const openStoredKey = async (keyPath: string, credentialPath: string): Promise<PuniKeyFile> => {
    try {
      return await refusingFileFaults(authKeyFiles.openExistingKey(keyPath));
    } catch (cause) {
      if (!(cause instanceof PuniKeyFileMissing)) throw cause;
      return refuseCall(
        `the key file ${keyPath} that ${credentialPath} names is missing; sign in again with puni dash auth login`,
        cause,
      );
    }
  };

  const login = async (input: PuniAuthLoginInput): Promise<PuniAuthLogin> => {
    const { keyPath, credentialPath } = pathsIn(input.directory);
    const key = await refusingFileFaults(authKeyFiles.openKey(keyPath));
    const requested = await authDeviceClient.requestDeviceCode(input, key.signer);
    const code = valueOf(requested, namedRefusal('the device request'));
    authPrompt.show(
      `To let this agent act for you, open ${code.verificationUriComplete ?? code.verificationUri} and confirm the code ${code.userCode}.\n`,
    );
    const token = await redeemWhenApproved(
      input,
      { code, key },
      { intervalSeconds: code.intervalSeconds, waitedSeconds: 0 },
    );
    if (token.tokenType.toLowerCase() !== 'dpop') {
      return refuseCall(
        `auth answered a ${token.tokenType} token, not one bound to the key by DPoP; nothing was stored`,
      );
    }
    // The agent token and where its key is: no person token, refresh token or private key.
    await authCredentialFiles.writeCredential(credentialPath, {
      token: token.accessToken,
      key: key.reference,
    });
    return {
      resource: input.resource,
      credentialPath,
      expiresInSeconds: token.expiresInSeconds,
    };
  };

  const call = async (input: PuniAuthCallInput): Promise<PuniAuthCall> => {
    const { credentialPath } = pathsIn(input.directory);
    const credential = await refusingFileFaults(authCredentialFiles.credentialAt(credentialPath));
    if (credential === undefined) {
      return refuseCall(
        `no agent token at ${credentialPath}; sign in first with puni dash auth login`,
      );
    }
    const parsed = toolArguments(input.arguments ?? '{}');
    if (parsed instanceof type.errors) {
      return refuseCall(`--arguments must be a JSON object: ${parsed.summary}`);
    }
    const resource = audienceOf(credential.token, credentialPath);
    const key = await openStoredKey(credential.key, credentialPath);
    const message = {
      jsonrpc: '2.0',
      id: callId,
      method: 'tools/call',
      params: { name: input.tool, arguments: parsed },
    };
    const sent = valueOf(
      await authDeviceClient.sendWithProof(
        { address: resource, method: 'POST', json: message },
        credential.token,
        key.signer,
      ),
      namedRefusal('the call'),
    );
    if (sent.status !== 200) {
      const refusal = resourceRefusal(jsonOf(sent.body));
      const said =
        refusal instanceof type.errors
          ? sent.body
          : `${refusal.error}: ${refusal.error_description ?? ''}`;
      if (sent.status >= firstServerErrorStatus) {
        return defectCall(
          `${resource} failed to answer the call with ${String(sent.status)}: ${said}`,
        );
      }
      return refuseCall(`${resource} refused the call with ${String(sent.status)}: ${said}`);
    }
    const answer = toolAnswer(rpcAnswerOf(sent.body));
    if (answer instanceof type.errors || answer.result === undefined) {
      const said = answer instanceof type.errors ? answer.summary : answer.error?.message;
      return refuseCall(`${resource} answered no result of ${input.tool}: ${said ?? sent.body}`);
    }
    const texts = answer.result.content.flatMap(({ text }) => (text === undefined ? [] : [text]));
    if (answer.result.isError === true) {
      return refuseCall(`${input.tool} failed at ${resource}: ${texts.join(' ')}`);
    }
    return { resource, texts };
  };

  return {
    'dash auth login': {
      name: 'dash auth login',
      run: async ({ input }) => ({ output: await login(input) }),
    },
    'dash auth call': {
      name: 'dash auth call',
      run: async ({ input }) => ({ output: await call(input) }),
    },
  };
}

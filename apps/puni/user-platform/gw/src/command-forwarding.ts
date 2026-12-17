import type { PuniGatewayCommandRequest } from '@puni-monorepo/user-platform-contracts';
import type { PuniCommandAnswer, PuniForwardCommand } from '@puni-monorepo/user-platform-realtime';

/** The token the socket was admitted by, as its auth frame gave it. */
const tokenOf = (headers: Headers) => headers.get('authorization')?.split(' ')[1] ?? '';

/**
 * Sends a client's command to auth's gateway command route, with the token the socket was admitted
 * by; auth decides it as the route for it decides a browser's, by the person the token names, and
 * its refusal reaches the client as it named it.
 */
export function forwardCommandsBy(feedClient: {
  sendCommand(asked: PuniGatewayCommandRequest): Promise<PuniCommandAnswer>;
}): PuniForwardCommand {
  return ({ request }, { command, grant }) =>
    feedClient.sendCommand({ token: tokenOf(request.headers), command, grant });
}

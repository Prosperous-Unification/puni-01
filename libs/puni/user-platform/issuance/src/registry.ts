import { PuniGrantTypeTaken } from './failures';

/** Each grant type the token endpoint redeems, by the value of `grant_type` that names it. */
export function createGrantTypeRegistry<Handler>() {
  const handlers = new Map<string, Handler>();
  return {
    register(grantType: string, handler: Handler): void {
      if (handlers.has(grantType)) throw new PuniGrantTypeTaken({ details: { grantType } });
      handlers.set(grantType, handler);
    },
    handlerOf: (grantType: string): Handler | undefined => handlers.get(grantType),
    grantTypes: (): readonly string[] => [...handlers.keys()],
  };
}

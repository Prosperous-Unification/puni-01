import { PuniTokenRefused } from './failures';

export function refuse(error: string, description: string): never {
  throw new PuniTokenRefused({ details: { error, error_description: description } });
}

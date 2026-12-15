import { authClient } from '../../auth-client';

export type PuniAuthAnswer<Body> = { readonly body: Body } | { readonly refusal: string };

interface PuniAuthFailure {
  readonly status: number;
  readonly statusText: string;
  readonly message?: string | undefined;
}

export function describeRefusal(failure: PuniAuthFailure): string {
  if ('error_description' in failure && typeof failure.error_description === 'string') {
    return failure.error_description;
  }
  return failure.message ?? failure.statusText;
}

/** Asks one of auth's own routes, outside better-auth's base path, on the page's origin. */
export async function askAuth<Body>(
  method: 'POST' | 'DELETE',
  path: string,
  body?: object,
): Promise<PuniAuthAnswer<Body>> {
  const { data: answered, error } = await authClient.$fetch<Body>(path, {
    baseURL: window.location.origin,
    method,
    ...(body !== undefined && { body }),
  });
  return error === null ? { body: answered } : { refusal: describeRefusal(error) };
}

export function readText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

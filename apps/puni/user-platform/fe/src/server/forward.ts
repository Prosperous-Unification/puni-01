/** As it came, but for the caller's address at the end of X-Forwarded-For, which auth judges. */
export async function forwardToAuth(
  request: Request,
  { authOrigin, callerAddress }: { readonly authOrigin: string; readonly callerAddress: string },
): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const headers = new Headers(request.headers);
  const forwardedFor = headers.get('x-forwarded-for');
  headers.set(
    'x-forwarded-for',
    forwardedFor === null ? callerAddress : `${forwardedFor}, ${callerAddress}`,
  );
  return fetch(`${authOrigin}${pathname}${search}`, {
    method: request.method,
    headers,
    body: request.body,
    redirect: 'manual',
    decompress: false,
  });
}

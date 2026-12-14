type PuniFetch = typeof globalThis.fetch;
type PuniFetchInput = Parameters<PuniFetch>[0];

interface FetchCall {
  readonly url: URL;
  /** Bun's own fetch looks names up and connects; a replacement, as the safe fetch, decides that. */
  readonly sender: 'runtime' | 'replacement';
  readonly toRequest: () => Request;
}

/** Answers a call, throws to refuse it, or returns `undefined` to leave it to the next. */
export type PuniFetchLayer = (call: FetchCall) => Promise<Response> | undefined;

const layers = { answering: new Set<PuniFetchLayer>(), refusing: new Set<PuniFetchLayer>() };
const senders = new WeakMap<PuniFetch, PuniFetch>();
const wrappers = new WeakMap<PuniFetch, PuniFetch>();

function requestOf(input: PuniFetchInput, init: BunFetchRequestInit): Request {
  return input instanceof Request ? new Request(input, init) : new Request(String(input), init);
}

function askLayers(input: PuniFetchInput, init: BunFetchRequestInit, sender: FetchCall['sender']) {
  const url = URL.parse(input instanceof Request ? input.url : String(input));
  if (url === null || init.unix !== undefined) return undefined;
  const call = { url, sender, toRequest: () => requestOf(input, init) };
  for (const layer of [...layers.answering, ...layers.refusing]) {
    const answer = layer(call);
    if (answer !== undefined) return answer;
  }
  return undefined;
}

function redirectTargetOf(url: string, response: Response): URL | undefined {
  const location = response.headers.get('location');
  if (location === null || ![301, 302, 303, 307, 308].includes(response.status)) return undefined;
  return new URL(location, url);
}

const redirectLimit = 20;

/** Follows redirects here, since Bun's fetch would follow one out of this machine unasked. */
async function fetchFollowing(
  send: PuniFetch,
  input: PuniFetchInput,
  init: BunFetchRequestInit,
): Promise<Response> {
  const given = requestOf(input, init);
  const { signal } = given;
  let { url, method } = given;
  let headers = new Headers(given.headers);
  let body = given.body === null ? null : await given.arrayBuffer();
  for (let redirects = 0; redirects <= redirectLimit; redirects += 1) {
    const sent: BunFetchRequestInit = {
      ...init,
      method,
      headers,
      body,
      signal,
      redirect: 'manual',
    };
    const response = await (askLayers(url, sent, 'runtime') ?? send(url, sent));
    const target = redirectTargetOf(url, response);
    if (target === undefined) {
      return Object.defineProperty(response, 'redirected', { value: redirects > 0 });
    }
    await response.body?.cancel();
    headers = new Headers(headers);
    if (target.origin !== new URL(url).origin) {
      for (const name of ['authorization', 'cookie']) headers.delete(name);
    }
    const { status } = response;
    if (status === 303 || (status < 303 && method === 'POST')) {
      method = method === 'HEAD' ? method : 'GET';
      body = null;
      for (const name of ['content-type', 'content-length']) headers.delete(name);
    }
    url = target.href;
  }
  throw new TypeError(`more than ${String(redirectLimit)} redirects lead to ${url}`);
}

async function fetchThroughLayers(
  send: PuniFetch,
  input: PuniFetchInput,
  init: BunFetchRequestInit = {},
): Promise<Response> {
  if (layers.answering.size + layers.refusing.size === 0) return send(input, init);
  const isRuntime = Function.prototype.toString.call(send).includes('[native code]');
  const redirect = init.redirect ?? (input instanceof Request ? input.redirect : 'follow');
  if (isRuntime && redirect === 'follow' && init.unix === undefined) {
    return fetchFollowing(send, input, init);
  }
  return askLayers(input, init, isRuntime ? 'runtime' : 'replacement') ?? send(input, init);
}

function wrap(send: PuniFetch): PuniFetch {
  const known = wrappers.get(send);
  if (known !== undefined) return known;
  const wrapper: PuniFetch = Object.assign(
    (input: PuniFetchInput, init?: BunFetchRequestInit) => fetchThroughLayers(send, input, init),
    {
      preconnect: () => {
        // A hint only, and one that would connect past the layers.
      },
    },
  );
  wrappers.set(send, wrapper);
  senders.set(wrapper, send);
  return wrapper;
}

let replaced: PropertyDescriptor | undefined;

/** Keeps the layers outermost whatever is assigned to the global fetch meanwhile. */
function wrapGlobalFetch(): void {
  if (replaced !== undefined) return;
  replaced = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  let send = globalThis.fetch;
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    enumerable: true,
    get: () => wrap(send),
    set: (next: PuniFetch) => {
      // What read the global fetch before it replaced it puts the wrapper back.
      send = senders.get(next) ?? next;
    },
  });
}

function unwrapGlobalFetch(): void {
  if (replaced === undefined || layers.answering.size + layers.refusing.size > 0) return;
  const current = globalThis.fetch;
  Object.defineProperty(globalThis, 'fetch', {
    ...replaced,
    value: senders.get(current) ?? current,
  });
  replaced = undefined;
}

/**
 * Puts `layer` before every `fetch` of this process, also before one that replaces the global fetch
 * later, as the safe fetch does, and returns what takes it away. An answering layer is asked before
 * every refusing one. `Bun.fetch` cannot be replaced, so a call of it passes by.
 */
export function addFetchLayer(kind: keyof typeof layers, layer: PuniFetchLayer): () => void {
  layers[kind].add(layer);
  wrapGlobalFetch();
  return () => {
    layers[kind].delete(layer);
    unwrapGlobalFetch();
  };
}

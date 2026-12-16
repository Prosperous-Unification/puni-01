import type {
  PuniIntrospection,
  PuniIntrospectionClient,
} from '@puni-monorepo/user-platform-ports';

interface PuniCachedAnswer {
  /** When the question was sent: auth's state is at least as new as this. */
  readonly askedAt: number;
  readonly introspection: PuniIntrospection;
}

interface PuniPendingQuestion {
  readonly askedAt: number;
  /** The client's own promise, by which a question knows whether a later one replaced it. */
  readonly asked: Promise<PuniIntrospection>;
  readonly answer: Promise<PuniIntrospection>;
}

/**
 * Auth's answers by token, not by grant, so that the tokens of a replayed family die with the
 * family; questions about one token at once share one request.
 */
export interface PuniIntrospectionCache {
  readonly windowMilliseconds: number;
  readonly answers: Map<string, PuniCachedAnswer>;
  readonly asking: Map<string, PuniPendingQuestion>;
}

export function createIntrospectionCache(windowMilliseconds: number): PuniIntrospectionCache {
  return { windowMilliseconds, answers: new Map(), asking: new Map() };
}

/** Answers are kept in the order they came, so the stale ones are the first. */
function removeStaleAnswers(cache: PuniIntrospectionCache, now: number): void {
  for (const [token, { askedAt }] of cache.answers) {
    if (now - askedAt < cache.windowMilliseconds) return;
    cache.answers.delete(token);
  }
}

/**
 * Auth's answer for `token`, asked anew once the window has passed, and a question still open
 * shared only within the window of when it was sent; rejects as the client does.
 */
export function introspectWithin(
  cache: PuniIntrospectionCache,
  { client, token, now }: { client: PuniIntrospectionClient; token: string; now: number },
): Promise<PuniIntrospection> {
  removeStaleAnswers(cache, now);
  const cached = cache.answers.get(token);
  // One that came late may stand behind a fresher one, where the sweep stops.
  if (cached !== undefined && now - cached.askedAt < cache.windowMilliseconds) {
    return Promise.resolve(cached.introspection);
  }
  const pending = cache.asking.get(token);
  if (pending !== undefined && now - pending.askedAt < cache.windowMilliseconds) {
    return pending.answer;
  }
  const asked = client.introspect(token);
  const isLatest = () => cache.asking.get(token)?.asked === asked;
  const answer = asked.then(
    (introspection) => {
      if (isLatest()) cache.asking.delete(token);
      const kept = cache.answers.get(token);
      if (cache.windowMilliseconds > 0 && (kept === undefined || kept.askedAt <= now)) {
        cache.answers.delete(token);
        cache.answers.set(token, { askedAt: now, introspection });
      }
      return introspection;
    },
    (cause: unknown) => {
      if (isLatest()) cache.asking.delete(token);
      throw cause;
    },
  );
  cache.asking.set(token, { askedAt: now, asked, answer });
  return answer;
}

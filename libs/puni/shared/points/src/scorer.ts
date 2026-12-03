import type { ReplyOrigin } from '@puni-monorepo/shared-workflow';

/** The model that gave a performed reply: that of its last try. */
function modelOf(origin: ReplyOrigin): string | undefined {
  return origin.kind === 'performed' ? origin.tries.at(-1)?.model : undefined;
}

/**
 * Why the maker of `scorer` may not score what those of `authors` wrote, or `undefined`. Models are
 * compared, whatever the profiles are called. A handed-out reply names none, so it cannot be told apart.
 */
export function scorerProblem(
  authors: readonly ReplyOrigin[],
  scorer: ReplyOrigin,
): string | undefined {
  const model = modelOf(scorer);
  return model !== undefined && authors.some((author) => modelOf(author) === model)
    ? `${model} wrote what it would score; let another model score it`
    : undefined;
}

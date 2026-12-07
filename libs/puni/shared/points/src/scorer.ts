import type { PuniReplyOrigin } from '@puni-monorepo/shared-workflow';

/** The model that gave a performed reply: that of its last try. */
function modelOf(origin: PuniReplyOrigin): string | undefined {
  return origin.kind === 'performed' ? origin.tries.at(-1)?.model : undefined;
}

/**
 * The model families whose bare name is an alias: one profile or agent may say `opus` where
 * another says `claude-opus-5-5`, and the alias may stand for any model of its family.
 */
const aliasFamilies: ReadonlySet<string> = new Set(['opus', 'sonnet', 'haiku']);

/**
 * `model` as one name, however a profile, an agent or a provider writes it: in lower case, without
 * a provider's prefix (`anthropic/`, `us.anthropic.`), a context size (`[1m]`), a date
 * (`-20250929`) or a version tag (`-v1:0`); a family alias becomes `claude-<family>`.
 */
function resolvedModel(model: string): string {
  const name = model
    .trim()
    .toLowerCase()
    .replace(/^(?:[a-z]+[./])?anthropic[./]/u, '')
    .replace(/\[[^\]]*\]$/u, '')
    .replace(/-v\d+(?::\d+)?$/u, '')
    .replace(/-\d{8}$/u, '');
  return aliasFamilies.has(name) ? `claude-${name}` : name;
}

/** The family `name` is the alias of, as {@link resolvedModel} writes it, or `undefined`. */
const familyOf = (name: string): string | undefined =>
  name.startsWith('claude-') && aliasFamilies.has(name.slice('claude-'.length)) ? name : undefined;

/**
 * Whether `one` and `other` may be the same model: their {@link resolvedModel} names are equal, or
 * one is a family alias and the other a model of that family.
 */
function maybeSameModel(one: string, other: string): boolean {
  const [first, second] = [resolvedModel(one), resolvedModel(other)];
  const inFamily = (alias: string, model: string) =>
    familyOf(alias) !== undefined && model.startsWith(`${alias}-`);
  return first === second || inFamily(first, second) || inFamily(second, first);
}

/**
 * Why the maker of `scorer` may not score what those of `authors` wrote, or `undefined`. Models are
 * compared by {@link maybeSameModel}, whatever the profiles are called, so an alias cannot score
 * the work of the model it stands for. A handed-out reply names none, so it cannot be told apart.
 */
export function scorerProblem(
  authors: readonly PuniReplyOrigin[],
  scorer: PuniReplyOrigin,
): string | undefined {
  const model = modelOf(scorer);
  if (model === undefined) return undefined;
  const same = authors.some((author) => {
    const written = modelOf(author);
    return written !== undefined && maybeSameModel(written, model);
  });
  return same ? `${model} wrote what it would score; let another model score it` : undefined;
}

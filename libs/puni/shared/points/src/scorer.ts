import type { PuniReplyOrigin } from '@puni-monorepo/shared-workflow';

function modelOf(origin: PuniReplyOrigin): string | undefined {
  return origin.kind === 'performed' ? origin.tries.at(-1)?.model : undefined;
}

/** One profile may say `opus` where another says `claude-opus-5-5`, and an alias may stand for any model of its family. */
const aliasFamilies: ReadonlySet<string> = new Set(['opus', 'sonnet', 'haiku']);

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

const familyOf = (name: string): string | undefined =>
  name.startsWith('claude-') && aliasFamilies.has(name.slice('claude-'.length)) ? name : undefined;

function maybeSameModel(one: string, other: string): boolean {
  const [first, second] = [resolvedModel(one), resolvedModel(other)];
  const inFamily = (alias: string, model: string) =>
    familyOf(alias) !== undefined && model.startsWith(`${alias}-`);
  return first === second || inFamily(first, second) || inFamily(second, first);
}

/** So an alias cannot score the work of the model it stands for; a handed-out reply names no model. */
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

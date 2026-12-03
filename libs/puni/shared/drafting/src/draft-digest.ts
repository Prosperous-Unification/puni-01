import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';

/** The digest that names exactly `draft`, whatever order its fields are in. */
export function digestOfDraft(draft: object): string {
  return sha256(canonicalJson(draft));
}

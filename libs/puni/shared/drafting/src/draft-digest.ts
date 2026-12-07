import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';

export function digestOfDraft(draft: object): string {
  return sha256(canonicalJson(draft));
}

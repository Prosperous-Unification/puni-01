import type { PuniRecordDraft } from './contract';
import { PuniRecordValueRefused } from './failures';
import type { PuniRecordStatusFields } from './record-text';
import { formatInstant, recordKeyForms } from './record-values';
import { firstStatuses } from './records-schema';

export function statusFieldsOf(draft: PuniRecordDraft, at: Date): PuniRecordStatusFields {
  const { author } = draft;
  if (author === undefined) {
    const details = {
      key: 'created-by',
      problem: 'is missing',
      form: recordKeyForms['created-by'],
    };
    throw new PuniRecordValueRefused({ details });
  }
  const made = formatInstant(at);
  return {
    status: draft.status ?? firstStatuses[draft.kind],
    'prev-status': 'none',
    'status-changed-at': made,
    'status-changed-by': author,
    'created-at': made,
    'created-by': author,
    'updated-at': made,
    'updated-by': author,
  };
}

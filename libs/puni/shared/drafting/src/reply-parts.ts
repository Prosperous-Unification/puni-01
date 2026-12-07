import { type } from 'arktype';

const text = 'string > 0';

/** What a part of a draft replies it traces. Only the goal is referred to without an id. */
export const tracesReplySchema = type({
  '+': 'reject',
  kind: "'goal' | 'question' | 'constraint' | 'requirement' | 'decision'",
  'id?': text,
}).array();

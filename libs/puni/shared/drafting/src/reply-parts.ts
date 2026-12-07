import { type } from 'arktype';

const text = 'string > 0';

export const tracesReplySchema = type({
  '+': 'reject',
  kind: "'goal' | 'question' | 'constraint' | 'requirement' | 'decision'",
  'id?': text,
}).array();

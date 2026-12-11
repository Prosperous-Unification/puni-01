import type { PuniJsonSchema } from './agent-port';
import { PuniWorkflowDefective } from './failures';
import type { PuniReplySchema } from './graph-tasks';

/** Without `$schema`, which not every agent's schema reader knows. A schema JSON cannot hold, such as one with a predicate or morph, is refused: the agent could not be told the rule. */
export function replySchemaOf(id: string, schema: PuniReplySchema): PuniJsonSchema {
  try {
    return { ...schema.toJsonSchema({ dialect: null }) };
  } catch (cause) {
    throw new PuniWorkflowDefective({
      details: { reason: `the reply schema of the task ${id} has no JSON schema` },
      cause,
    });
  }
}

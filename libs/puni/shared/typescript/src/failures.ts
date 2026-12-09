import { defineException } from 'application-exception';

export const PuniDeclaredFunctionRun = defineException({
  tag: 'puni/shared-typescript/DeclaredFunctionRun',
  message: 'this function was read from a workflow module, not run',
});

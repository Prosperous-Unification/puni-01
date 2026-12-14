import { defineException } from 'application-exception';

export const PuniDeclaredFunctionRun = defineException({
  tag: 'puni/shared-typescript/DeclaredFunctionRun',
  message: 'this function was read from a workflow module, not run',
});

export const PuniComponentUndocumented = defineException({
  tag: 'puni/shared-typescript/ComponentUndocumented',
  message: ({ component, modulePath }: { component: string; modulePath: string }) =>
    `the component ${component} of ${modulePath} has no JSDoc; write its usage on the component`,
});

export const PuniComponentPropsMissing = defineException({
  tag: 'puni/shared-typescript/ComponentPropsMissing',
  message: ({
    component,
    propsName,
    modulePath,
  }: {
    component: string;
    propsName: string;
    modulePath: string;
  }) =>
    `the component ${component} has no props: ${modulePath} declares no interface or type ${propsName} with export before it`,
});

export const PuniComponentExamplesMissing = defineException({
  tag: 'puni/shared-typescript/ComponentExamplesMissing',
  message: ({
    component,
    examplesPath,
    problem,
  }: {
    component: string;
    examplesPath: string;
    problem: 'does not exist' | 'exports no example';
  }) => `the component ${component} has no examples: ${examplesPath} ${problem}`,
});

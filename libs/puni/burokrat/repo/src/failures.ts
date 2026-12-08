import { defineException } from 'application-exception';

export const PuniRemoteNameRefused = defineException({
  tag: 'puni/burokrat-repo/RemoteNameRefused',
  message: ({ option, value, form }: { option: string; value: string; form: string }) =>
    `${option} ${JSON.stringify(value)} is refused; expected ${form}`,
});

export const PuniSourceRulesMissing = defineException({
  tag: 'puni/burokrat-repo/SourceRulesMissing',
  message: ({ file }: { file: string }) => `${file} has no ## Rules section to copy`,
});

export const PuniTemplatePlaceholderUnfilled = defineException({
  tag: 'puni/burokrat-repo/TemplatePlaceholderUnfilled',
  message: ({ placeholder }: { placeholder: string }) =>
    `the template placeholder {{${placeholder}}} has no value`,
});

export const PuniRulesSectionMissing = defineException({
  tag: 'puni/burokrat-repo/RulesSectionMissing',
  message: ({ file }: { file: string }) => `${file} has no ## Rules section to rewrite`,
});

export const PuniSourceRulesStale = defineException({
  tag: 'puni/burokrat-repo/SourceRulesStale',
  message: ({ file, rulesVersion }: { file: string; rulesVersion: number }) =>
    `${file} holds an older rules version than ${String(rulesVersion)}; build puni from a checkout that holds rules version ${String(rulesVersion)}`,
});

import { defineException } from 'application-exception';

/** A `--name` or `--owner` that names no GitHub repository or owner: a refused command line. */
export const PuniRemoteNameRefused = defineException({
  tag: 'puni/burokrat-repo/RemoteNameRefused',
  message: ({ option, value, form }: { option: string; value: string; form: string }) =>
    `${option} ${JSON.stringify(value)} is refused; expected ${form}`,
});

/** The `AGENTS.md` puni ships holds no `## Rules` section to copy: a defect of its build. */
export const PuniSourceRulesMissing = defineException({
  tag: 'puni/burokrat-repo/SourceRulesMissing',
  message: ({ file }: { file: string }) => `${file} has no ## Rules section to copy`,
});

/** A template placeholder with no value: a defect of this library's templates. */
export const PuniTemplatePlaceholderUnfilled = defineException({
  tag: 'puni/burokrat-repo/TemplatePlaceholderUnfilled',
  message: ({ placeholder }: { placeholder: string }) =>
    `the template placeholder {{${placeholder}}} has no value`,
});

/** A system-state `AGENTS.md` with no `## Rules` section for `repo upgrade` to rewrite. */
export const PuniRulesSectionMissing = defineException({
  tag: 'puni/burokrat-repo/RulesSectionMissing',
  message: ({ file }: { file: string }) => `${file} has no ## Rules section to rewrite`,
});

/**
 * The `AGENTS.md` puni ships holds a rules section other than that of the epoch being written: the
 * rules of an older epoch, which a new or upgraded repository must not take; a defect of its build.
 */
export const PuniSourceRulesStale = defineException({
  tag: 'puni/burokrat-repo/SourceRulesStale',
  message: ({ file, epoch }: { file: string; epoch: number }) =>
    `${file} holds the rules of an older epoch than ${String(epoch)}; build puni from a checkout that holds the rules of epoch ${String(epoch)}`,
});

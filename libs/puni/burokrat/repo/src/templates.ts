import { agentsTemplates } from '@puni-monorepo/shared-checkout';
import stateReadme from './templates/state-readme.md.tmpl' with { type: 'text' };
import { PuniTemplatePlaceholderUnfilled } from './failures';

/**
 * The texts a new repository pair starts with, each a template of the `{{placeholder}}`s its
 * caller fills: each `AGENTS.md` is `agentsTemplates` of `@puni-monorepo/shared-checkout`, which says
 * how the state one ends with the rules section.
 */
export const templates = {
  recordsAgents: agentsTemplates['system-records'],
  stateAgents: agentsTemplates['system-state'],
  stateReadme,
} as const;

/** The `.gitignore` a new system-state repository starts with: the files of editors and the desktop. */
export const newGitignore = '.DS_Store\n.idea/\n';

/** The `.gitignore` a new records repository starts with: the state files of runs are ignored too. */
export const newRecordsGitignore = `${newGitignore}/dash/runs/\n`;

/**
 * `template` with each `{{key}}` replaced by `values[key]`; a value is inserted as it is, never
 * read for placeholders itself.
 *
 * @throws PuniTemplatePlaceholderUnfilled when a placeholder has no value.
 */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([a-zA-Z]+)\}\}/gu, (_match, key: string) => {
    const value = values[key];
    if (value === undefined)
      throw new PuniTemplatePlaceholderUnfilled({ details: { placeholder: key } });
    return value;
  });
}

import { agentsTemplates } from '@puni-monorepo/shared-checkout';
import stateReadme from './templates/state-readme.md.tmpl' with { type: 'text' };
import { PuniTemplatePlaceholderUnfilled } from './failures';

export const templates = {
  recordsAgents: agentsTemplates['system-records'],
  stateAgents: agentsTemplates['system-state'],
  stateReadme,
} as const;

export const newGitignore = '.DS_Store\n.idea/\n';

export const newRecordsGitignore = `${newGitignore}/dash/runs/\n`;

/** A value is inserted as it is, never read for placeholders itself. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([a-zA-Z]+)\}\}/gu, (_match, key: string) => {
    const value = values[key];
    if (value === undefined)
      throw new PuniTemplatePlaceholderUnfilled({ details: { placeholder: key } });
    return value;
  });
}

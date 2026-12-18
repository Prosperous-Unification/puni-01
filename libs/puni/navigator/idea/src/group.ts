import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniIdeaCommandBindings } from './contract';
import { ideaAddCommandBinding, ideaAddParser } from './idea-add.command';
import { ideaDueCommandBinding, ideaDueParser } from './idea-due.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['idea'] };

export const ideaParser = map(
  optional(
    or(
      describedCommand('add', ideaAddParser, {
        brief: message`File an idea kept for later in the records repository.`,
        description: message`Writes the idea as a Markdown file under nav/ideas/<status>/ of the records checkout, a draft unless --status says otherwise, and prints its path. The body needs the sections Idea, Why not now and When it is a go, each filled, so pass it with --body-file; the author's words, the due day and the go conditions follow it as a data block. Use it for work that should wait for a day or a condition.`,
        examples: [
          {
            line: 'puni navigator idea add --title "Example cache" --topics perf --summary "Cache the example lookups once traffic grows." --body-file idea.md --asked "Cache it when it gets slow." --due 2026-03-01 --condition "Lookups take over a second."',
            says: 'Files idea.md as a draft idea due on 1 March 2026 and prints its path.',
          },
        ],
      }),
      describedCommand('due', ideaDueParser, {
        brief: message`List the waiting ideas whose due day has come, with their go conditions.`,
        description: message`Reads the draft ideas of the records repository that nothing supersedes and lists those due by the day, undated ones first, then the earliest. Each line gives the due day, path and title, then the words the author asked in and the go conditions. It changes nothing.`,
        examples: [
          { line: 'puni navigator idea due', says: 'Lists the ideas due today, in UTC.' },
          {
            line: 'puni navigator idea due --on 2026-01-01 --json',
            says: 'Lists, as JSON, the ideas due by 1 January 2026.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const ideaCommandBindings: PuniIdeaCommandBindings = {
  'navigator idea add': ideaAddCommandBinding,
  'navigator idea due': ideaDueCommandBinding,
};

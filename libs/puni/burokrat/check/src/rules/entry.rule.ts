import {
  agentsSections,
  countWords,
  formatMapCommand,
  readHeadings,
  readRulesSection,
  type PuniRepositoryType,
  rulesUpgradeCommand,
} from '@puni-monorepo/shared-checkout';
import { agentsWordBudget, readmeWordBudget } from '../budgets';
import { agentsRulesDigests, digestRulesSection } from '../agents-rules';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

function readOptional({ files }: PuniRuleReading, path: string): string | undefined {
  return files.exists(path) ? files.readText(path) : undefined;
}

function requireFile(id: string, path: string, remedy: string): PuniRepositoryRule {
  return {
    id,
    since: 1,
    remedy,
    judge: ({ files }) => (files.exists(path) ? [] : [{ path, message: 'is missing' }]),
  };
}

function limitWords(id: string, path: string, budget: number): PuniRepositoryRule {
  return {
    id,
    since: 1,
    remedy: `shorten ${path} to at most ${String(budget)} words`,
    judge(reading) {
      const text = readOptional(reading, path);
      if (text === undefined) return [];
      const words = countWords(text);
      return words <= budget
        ? []
        : [{ path, message: `has ${String(words)} words; at most ${String(budget)}` }];
    },
  };
}

export const requireAgents = requireFile(
  'agents.exists',
  'AGENTS.md',
  'create AGENTS.md at the root: the rules every session here follows',
);

export const limitAgentsWords = limitWords('agents.words', 'AGENTS.md', agentsWordBudget);

const indexFile = 'wiki/index/index.md';

export const requireAgentsIndexLine: PuniRepositoryRule = {
  id: 'agents.index',
  since: 1,
  until: 2,
  remedy: `name ${indexFile} in AGENTS.md as the map to read first, or run \`${rulesUpgradeCommand}\` to take the rules of epoch 2`,
  judge(reading) {
    const text = readOptional(reading, 'AGENTS.md');
    if (text === undefined || text.includes(indexFile)) return [];
    return [{ path: 'AGENTS.md', message: `does not name ${indexFile}` }];
  },
};

const mapCommand = formatMapCommand('puni');

export const requireAgentsMapLine: PuniRepositoryRule = {
  id: 'agents.index',
  since: 2,
  remedy: `replace \`${indexFile}\` in AGENTS.md with \`${mapCommand}\`; where it names neither, add the line: - Unsure where something lives? \`${mapCommand}\` prints the map from a task to the file to read first.`,
  judge(reading) {
    const text = readOptional(reading, 'AGENTS.md');
    if (text === undefined || text.includes(mapCommand)) return [];
    return [{ path: 'AGENTS.md', message: `does not name ${mapCommand}` }];
  },
};

/** One rule per keyed epoch, so a changed rules text is a later rule like any other. */
export function pinAgentsRules(digests: Readonly<Record<number, string>>): PuniRepositoryRule[] {
  const epochs = Object.keys(digests)
    .map(Number)
    .sort((left, right) => left - right);
  return epochs.map((since, index): PuniRepositoryRule => {
    const until = epochs[index + 1];
    const digest = digests[since] ?? '';
    const restore = 'restore the rules section (git show origin/main:AGENTS.md)';
    return {
      id: 'agents.rules',
      since,
      ...(until === undefined ? {} : { until }),
      remedy:
        until === undefined
          ? `${restore}; if the owner changed the rules, add the digest printed here to agentsRulesDigests in the Burokrat check library under the next epoch`
          : `${restore}, then run ${rulesUpgradeCommand} to take the rules of epoch ${String(until)}`,
      judge(reading) {
        const text = readOptional(reading, 'AGENTS.md');
        if (text === undefined) return [];
        const section = readRulesSection(text);
        if (section === undefined) {
          return [{ path: 'AGENTS.md', message: 'has no ## Rules heading' }];
        }
        const actual = digestRulesSection(section);
        return actual === digest
          ? []
          : [
              {
                path: 'AGENTS.md',
                message: `rules section digests to ${actual}, not ${digest}, the rules in force at epoch ${String(reading.registry.rules)}`,
              },
            ];
      },
    };
  });
}

export const keepAgentsRules: readonly PuniRepositoryRule[] = pinAgentsRules(agentsRulesDigests);

export function limitAgentsHeadings(type: PuniRepositoryType): PuniRepositoryRule {
  const allowed = agentsSections[type];
  const listed = allowed.map((title) => `## ${title}`).join(', ');
  return {
    id: 'agents.headings',
    since: 1,
    remedy: `remove the heading and its section, or move its text into an existing section; AGENTS.md holds one # title and only ${listed}, as puni burokrat repo init seeds it`,
    judge(reading) {
      const text = readOptional(reading, 'AGENTS.md');
      if (text === undefined) return [];
      const seen = new Set<string>();
      let titled = false;
      return readHeadings(text).flatMap(({ level, text: title, line }): PuniRuleBreach[] => {
        const at = `line ${String(line)}`;
        const shown = `${'#'.repeat(level)} ${title}`;
        if (level === 1) {
          if (!titled) {
            titled = true;
            return [];
          }
          return [{ path: 'AGENTS.md', message: `${at} is a second title, "${shown}"` }];
        }
        if (!allowed.includes(title)) {
          return [
            {
              path: 'AGENTS.md',
              message: `${at} is the heading "${shown}", which puni does not declare for AGENTS.md`,
            },
          ];
        }
        if (seen.has(title)) {
          return [{ path: 'AGENTS.md', message: `${at} repeats the heading "${shown}"` }];
        }
        seen.add(title);
        return [];
      });
    },
  };
}

export const limitStateAgentsHeadings = limitAgentsHeadings('system-state');

export const limitRecordsAgentsHeadings = limitAgentsHeadings('system-records');

export const requireClaudeLink: PuniRepositoryRule = {
  id: 'claude.symlink',
  since: 1,
  remedy: 'recreate the link: ln -sf AGENTS.md CLAUDE.md',
  judge({ files }) {
    const path = 'CLAUDE.md';
    const kind = files.describe(path);
    if (kind === 'absent') return [{ path, message: 'is missing' }];
    if (kind === 'directory') {
      return [
        {
          path,
          message: 'is a directory, not a symlink to AGENTS.md',
          remedy: 'remove the directory, then link: rm -r CLAUDE.md && ln -s AGENTS.md CLAUDE.md',
        },
      ];
    }
    if (kind !== 'symlink') return [{ path, message: 'is not a symlink to AGENTS.md' }];
    const target = files.readLinkTarget(path);
    return target === 'AGENTS.md' ? [] : [{ path, message: `points to ${target}, not AGENTS.md` }];
  },
};

export const requireReadme = requireFile(
  'readme.exists',
  'README.md',
  'create README.md at the root: what the repository is, for a person arriving',
);

export const limitReadmeWords = limitWords('readme.words', 'README.md', readmeWordBudget);

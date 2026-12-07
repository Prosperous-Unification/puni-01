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

/** `AGENTS.md` exists at the root. */
export const agentsExists = requireFile(
  'agents.exists',
  'AGENTS.md',
  'create AGENTS.md at the root: the rules every session here follows',
);

/** `AGENTS.md` stays within {@link agentsWordBudget}; a missing file is `agents.exists`'s. */
export const agentsWords = limitWords('agents.words', 'AGENTS.md', agentsWordBudget);

/** The generated index file AGENTS.md named before the map was printed. */
const indexFile = 'wiki/index/index.md';

/**
 * `AGENTS.md` names the generated entry point, `index.md` of `wiki/index`: the judgement up to
 * epoch 2, which {@link agentsNamesMap} replaces.
 */
export const agentsNamesIndex: PuniRepositoryRule = {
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

/** The command printing the map, as `AGENTS.md` names it, run through `bun run` or not. */
const mapCommand = formatMapCommand('puni');

/** `AGENTS.md` names the command that prints the map, `puni burokrat wiki map`. */
export const agentsNamesMap: PuniRepositoryRule = {
  id: 'agents.index',
  since: 2,
  remedy: `replace \`${indexFile}\` in AGENTS.md with \`${mapCommand}\`; where it names neither, add the line: - Unsure where something lives? \`${mapCommand}\` prints the map from a task to the file to read first.`,
  judge(reading) {
    const text = readOptional(reading, 'AGENTS.md');
    if (text === undefined || text.includes(mapCommand)) return [];
    return [{ path: 'AGENTS.md', message: `does not name ${mapCommand}` }];
  },
};

/**
 * The `agents.rules` rules of `digests`, one per epoch it keys: `AGENTS.md` holds a `## Rules`
 * section whose {@link digestRulesSection} is that epoch's digest, from that epoch until the next
 * one keyed, so a changed rules text is a later rule like any other. Any edit to the rules but
 * rewrapping is a finding; a missing file is `agents.exists`'s.
 */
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

/** {@link pinAgentsRules} of {@link agentsRulesDigests}, the owner's rules. */
export const agentsKeepRules: readonly PuniRepositoryRule[] = pinAgentsRules(agentsRulesDigests);

/**
 * `AGENTS.md` of a `type` repository holds only the headings puni seeds it with: one `# ` title,
 * and `## ` sections only of `agentsSections` of `@puni-monorepo/shared-checkout`, each once. Any other
 * heading of level 1 or 2, setext included, is a breach naming it; a missing file is
 * `agents.exists`'s. Text inside an allowed section is not judged.
 */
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

/** {@link limitAgentsHeadings} of a system-state repository. */
export const stateAgentsHeadings = limitAgentsHeadings('system-state');

/** {@link limitAgentsHeadings} of a system-records repository. */
export const recordsAgentsHeadings = limitAgentsHeadings('system-records');

/** `CLAUDE.md` is a symlink whose target is exactly `AGENTS.md`. */
export const claudeLinksAgents: PuniRepositoryRule = {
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

/** `README.md` exists at the root. */
export const readmeExists = requireFile(
  'readme.exists',
  'README.md',
  'create README.md at the root: what the repository is, for a person arriving',
);

/** `README.md` stays within {@link readmeWordBudget}; a missing file is `readme.exists`'s. */
export const readmeWords = limitWords('readme.words', 'README.md', readmeWordBudget);

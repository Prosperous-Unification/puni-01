import { join } from 'node:path';
import {
  type PuniCheckoutFiles,
  declareDocType,
  type PuniDocTypeName,
  docTypesEpoch,
  explainDefect,
  type PuniRegisteredRepository,
  repinRegistry,
  replaceRulesSection,
  requirePinReached,
  PuniRulesPinAhead,
} from '@puni-monorepo/shared-checkout';
import type { PuniRepoRequirements, PuniRulesPinUpgrader } from './contract';
import { PuniRulesSectionMissing, PuniSourceRulesMissing, PuniSourceRulesStale } from './failures';
import { readSourceCheckout } from './source-checkout';

/** The entry files raising a pin to {@link docTypesEpoch} declares a type in, by repository type. */
const entryTypes = {
  'system-state': { 'AGENTS.md': 'agents', 'README.md': 'readme' },
  'system-records': { 'AGENTS.md': 'agents' },
} as const satisfies Readonly<Record<string, Readonly<Record<string, PuniDocTypeName>>>>;

/**
 * The entry files of `files`, a checkout of a `type` repository, that raising the pin `from` to
 * {@link docTypesEpoch} or later declares a type in, each with its text then: its text in `texts`
 * or else on disk, opened by the front matter of its type when it declares none. Only those it
 * changes are returned.
 */
function declareEntryTypes(
  files: PuniCheckoutFiles,
  type: PuniRegisteredRepository['type'],
  texts: Readonly<Record<string, string>>,
): Record<string, string> {
  const declared: Record<string, string> = {};
  for (const [path, docType] of Object.entries(entryTypes[type])) {
    if (!files.exists(path)) continue;
    const text = texts[path] ?? files.readText(path);
    const next = declareDocType(text, docType);
    if (next !== files.readText(path)) declared[path] = next;
  }
  return declared;
}

/**
 * The {@link PuniRulesPinUpgrader}. The repository is the system-state one of the nearest `puni.json`
 * at or above `cwd`; the latest epoch is `latestRules.epoch`, and the rules section in force
 * there is that of the `AGENTS.md` `puni` ships, as `repo init` copies it. A pin at the latest
 * is `current`, and one past it `refused`. Otherwise every repository of the project is judged
 * by `latestRules` as the upgrade would leave it: with findings it is `failing` and nothing is
 * written; with none, the `AGENTS.md` rules section is rewritten with the one in force, then
 * `puni.json` with the latest pin, every other key kept in its order, and it is `upgraded`.
 * Raising a pin below {@link docTypesEpoch} to it or later also opens each entry file of either
 * repository that declares no document type (`AGENTS.md`, and the system-state `README.md`)
 * with the front matter of its type, as `repo init` now seeds them, judged so and written with
 * the rest; any other Markdown file declaring none is a finding of the judgement. A repository
 * that cannot be found or read, an `AGENTS.md` of it with no rules section, or a shipped
 * `AGENTS.md` without the latest epoch's rules, is `defective`. Anything else propagates.
 */
export function createRulesPinUpgrade({
  checkoutRegistry,
  checkoutFiles,
  programSource,
  latestRules,
}: PuniRepoRequirements): PuniRulesPinUpgrader {
  /** The records checkout of the project of `found`, or `undefined` when it is not beside it. */
  const openRecords = (found: PuniRegisteredRepository): PuniCheckoutFiles | undefined => {
    try {
      const records = checkoutRegistry.resolve(found, 'system-records');
      return checkoutFiles.open(records.root, records.type);
    } catch (caught) {
      if (explainDefect(caught) === undefined) throw caught;
      return undefined;
    }
  };
  const upgrade = (cwd: string) => {
    const found = checkoutRegistry.locate(cwd);
    const { root, registry } = checkoutRegistry.resolve(found, 'system-state');
    const from = registry.rules;
    const to = latestRules.epoch;
    requirePinReached(registry, to, programSource.version);
    if (from === to) return { kind: 'current', epoch: to } as const;
    const files = checkoutFiles.open(root, 'system-state');
    const { rules } = readSourceCheckout({ programSource, latestRules });
    const agents = replaceRulesSection(files.readText('AGENTS.md'), rules);
    if (agents === undefined) {
      throw new PuniRulesSectionMissing({ details: { file: join(root, 'AGENTS.md') } });
    }
    const declaring = from < docTypesEpoch && to >= docTypesEpoch;
    const state = declaring
      ? { ...declareEntryTypes(files, 'system-state', { 'AGENTS.md': agents }) }
      : {};
    const records = declaring ? openRecords(found) : undefined;
    const recordsTexts =
      records === undefined ? {} : declareEntryTypes(records, 'system-records', {});
    const texts = {
      'system-state': { 'AGENTS.md': agents, ...state },
      'system-records': recordsTexts,
    };
    const findings = latestRules.judge(cwd, texts);
    if (Object.values(findings).some((list) => list.length > 0)) {
      return { kind: 'failing', from, to, findings } as const;
    }
    const pinned = repinRegistry(files.readText('puni.json'), join(root, 'puni.json'), to);
    for (const [path, text] of Object.entries(texts['system-state'])) files.write(path, text);
    for (const [path, text] of Object.entries(recordsTexts)) records?.write(path, text);
    files.write('puni.json', pinned);
    return { kind: 'upgraded', from, to } as const;
  };
  return {
    upgrade(cwd) {
      try {
        return upgrade(cwd);
      } catch (caught) {
        if (caught instanceof PuniRulesPinAhead) {
          return { kind: 'refused', reason: caught.message };
        }
        if (
          caught instanceof PuniSourceRulesMissing ||
          caught instanceof PuniSourceRulesStale ||
          caught instanceof PuniRulesSectionMissing
        ) {
          return { kind: 'defective', reason: caught.message };
        }
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason };
      }
    },
  };
}

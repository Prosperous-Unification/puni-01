import { join } from 'node:path';
import {
  type PuniCheckoutFiles,
  declareDocType,
  type PuniDocTypeName,
  docTypesRulesVersion,
  explainDefect,
  ideaRulesVersion,
  type PuniRegisteredRepository,
  repinRegistry,
  rulesVersionKey,
  replaceRulesSection,
  requirePinReached,
  PuniRulesPinAhead,
} from '@puni-monorepo/shared-checkout';
import type { PuniRepoRequirements, PuniRulesPinUpgrader } from './contract';
import { PuniRulesSectionMissing, PuniSourceRulesMissing, PuniSourceRulesStale } from './failures';
import { readSourceCheckout } from './source-checkout';

const entryTypes = {
  'system-state': { 'AGENTS.md': 'agents', 'README.md': 'readme' },
  'system-records': { 'AGENTS.md': 'agents' },
} as const satisfies Readonly<Record<string, Readonly<Record<string, PuniDocTypeName>>>>;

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
 * Names `ideas/` beside `research/` in the records AGENTS.md, where repo init lists the nav/ kinds;
 * one that lists them otherwise is left to `records.agents-kinds` to name.
 */
function nameIdeas(
  files: PuniCheckoutFiles,
  texts: Readonly<Record<string, string>>,
): Record<string, string> {
  const text = texts['AGENTS.md'] ?? (files.exists('AGENTS.md') ? files.readText('AGENTS.md') : '');
  if (text.includes('`ideas/`') || !text.includes('`research/`')) return { ...texts };
  return {
    ...texts,
    'AGENTS.md': text.replace('`research/`', '`research/`, `ideas/` (kept for later)'),
  };
}

/** Judges every repository as the upgrade would leave it; with findings, writes nothing. */
export function createRulesPinUpgrade({
  checkoutRegistry,
  checkoutFiles,
  programSource,
  latestRules,
}: PuniRepoRequirements): PuniRulesPinUpgrader {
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
    const from = registry.rulesVersion;
    const to = latestRules.rulesVersion;
    requirePinReached(registry, to, programSource.version);
    const files = checkoutFiles.open(root, 'system-state');
    if (from === to) {
      if (registry.rulesVersionKey === rulesVersionKey) {
        return { kind: 'current', rulesVersion: to } as const;
      }
      files.write(
        'puni.json',
        repinRegistry(files.readText('puni.json'), join(root, 'puni.json'), to),
      );
      return { kind: 'current', rulesVersion: to, rekeyedFrom: registry.rulesVersionKey } as const;
    }
    const { rules } = readSourceCheckout({ programSource, latestRules });
    const agents = replaceRulesSection(files.readText('AGENTS.md'), rules);
    if (agents === undefined) {
      throw new PuniRulesSectionMissing({ details: { file: join(root, 'AGENTS.md') } });
    }
    const declaring = from < docTypesRulesVersion && to >= docTypesRulesVersion;
    const state = declaring
      ? { ...declareEntryTypes(files, 'system-state', { 'AGENTS.md': agents }) }
      : {};
    const naming = from < ideaRulesVersion && to >= ideaRulesVersion;
    const records = declaring || naming ? openRecords(found) : undefined;
    const declared =
      records === undefined || !declaring ? {} : declareEntryTypes(records, 'system-records', {});
    const recordsTexts = records === undefined || !naming ? declared : nameIdeas(records, declared);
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
        return { kind: 'defective', reason, cause: caught };
      }
    },
  };
}

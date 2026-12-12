import { judgeSettingsLayout } from './rules/records-layout.rule';
import {
  judgeAgentsKinds,
  judgeIdeaRecords,
  requireAgentsKinds,
  requireIdeaData,
} from './rules/ideas.rule';
import { requireBuildReports } from './rules/builds.rule';
import { requireChangedDocs } from './rules/changes.rule';
import { judgeFiledPlans, judgeRecordPoints, judgeScoredFiledPlans } from './rules/plans.rule';
import type { PuniRepositoryType } from '@puni-monorepo/shared-checkout';
import { agentsRulesDigests } from './agents-rules';
import {
  type PuniCheckRules,
  latestRulesVersionOf,
  type PuniLeveledRule,
  listEveryRule,
  type PuniRepositoryRule,
  type PuniRuleLevel,
} from './finding';
import { forbidFileHeaders, requireBunScripts } from './rules/code.rule';
import { requireValidWorkflows } from './rules/workflows.rule';
import {
  requireAgents,
  keepAgentsRules,
  requireAgentsMapLine,
  limitAgentsWords,
  requireClaudeLink,
  requireReadme,
  limitReadmeWords,
  limitRecordsAgentsHeadings,
  limitStateAgentsHeadings,
} from './rules/entry.rule';
import { judgeEntryKinds } from './rules/entries.rule';
import { judgeRecordsDocTypes, judgeStateDocTypes } from './rules/doc-types.rule';
import { confineRecordsName, forbidTypedDates } from './rules/history.rule';
import {
  forbidGeneratedIndex,
  limitIndexWords,
  requirePurposes,
  requireReadFirst,
  requireReadWhen,
  requireScope,
} from './rules/index.rule';
import { judgeTypedDocSymbols, limitGlossaryWords, limitTypedPageWords } from './rules/wiki.rule';
import { judgeGlossaryEntries, judgeGlossaryWording } from './rules/glossary.rule';
import { resolveAgentsLinks, resolveReadLinks } from './rules/links.rule';
import {
  judgeStatusFrontMatter,
  judgeRecordData,
  judgeRecordNames,
  judgeReviewRecords,
  judgeSupersessionLists,
} from './rules/records.rule';
import { judgeRecordLifecycle } from './rules/records-lifecycle.rule';
import { judgeTypedDocCommands, judgeTypedDocPaths } from './rules/docs.rule';
import {
  judgeDocLinks,
  judgeTypedDocReferences,
  judgeTypedDocSpans,
} from './rules/references.rule';
import { judgeSourceReading } from './rules/sources.rule';
import { requireProjectTargets } from './rules/project.rule';
import {
  forbidPlaintextSecrets,
  forbidRecordsAddresses,
  forbidStateAddresses,
} from './rules/secrets.rule';
import { matchReadRecordsLocation, requireCiGate } from './rules/workspace.rule';

const at =
  (level: PuniRuleLevel) =>
  (rule: PuniRepositoryRule): PuniLeveledRule => ({ level, rule });

export const codeRules: readonly PuniLeveledRule[] = [
  ...[
    requireAgents,
    limitAgentsWords,
    requireAgentsMapLine,
    ...keepAgentsRules,
    limitStateAgentsHeadings,
    requireClaudeLink,
    requireReadme,
    limitReadmeWords,
    limitIndexWords,
    matchReadRecordsLocation,
    requireCiGate,
    requirePurposes,
    forbidGeneratedIndex,
    requireReadWhen,
    requireReadFirst,
    requireScope,
    requireValidWorkflows,
    judgeGlossaryEntries,
    judgeGlossaryWording,
  ].map(at('repository')),
  ...[
    forbidTypedDates,
    confineRecordsName,
    resolveReadLinks,
    forbidPlaintextSecrets,
    forbidStateAddresses,
    forbidFileHeaders,
    requireBunScripts,
    requireProjectTargets,
    judgeTypedDocPaths,
    judgeTypedDocCommands,
    limitTypedPageWords,
    limitGlossaryWords,
    judgeTypedDocSymbols,
    judgeTypedDocReferences,
    judgeTypedDocSpans,
    judgeDocLinks,
    judgeSourceReading,
    judgeEntryKinds,
    judgeStateDocTypes,
  ].map(at('project')),
];

export const recordsRules: readonly PuniLeveledRule[] = [
  requireAgents,
  requireClaudeLink,
  limitAgentsWords,
  limitRecordsAgentsHeadings,
  judgeEntryKinds,
  resolveAgentsLinks,
  judgeSettingsLayout,
  requireAgentsKinds,
  judgeAgentsKinds,
  judgeRecordNames,
  judgeStatusFrontMatter,
  judgeRecordData,
  judgeFiledPlans,
  judgeScoredFiledPlans,
  judgeRecordPoints,
  judgeReviewRecords,
  judgeIdeaRecords,
  requireIdeaData,
  judgeSupersessionLists,
  requireBuildReports,
  judgeRecordsDocTypes,
  forbidPlaintextSecrets,
  forbidRecordsAddresses,
].map(at('repository'));

const ruleSets: Readonly<Record<PuniRepositoryType, readonly PuniLeveledRule[]>> = {
  'system-state': codeRules,
  'system-records': recordsRules,
};

export const crossProjectRules: readonly PuniRepositoryRule[] = [
  resolveReadLinks,
  judgeTypedDocPaths,
  judgeTypedDocSymbols,
  judgeTypedDocReferences,
  judgeTypedDocSpans,
  judgeDocLinks,
  judgeEntryKinds,
];

const perFileRules: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>> = {
  'system-state': [forbidPlaintextSecrets, forbidStateAddresses],
  'system-records': [forbidPlaintextSecrets, forbidRecordsAddresses, judgeReviewRecords],
};

const changeRules: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>> = {
  'system-state': [requireChangedDocs],
  'system-records': [judgeRecordLifecycle],
};

/**
 * `sets` and `crossProject` judge a checkout. `changes` judges each commit of a `--commits` range,
 * for what no one checkout shows: documentation left behind, or a filed record rewritten or removed,
 * a merge by what it does to the branch it lands on.
 */
export const checkRules: PuniCheckRules = {
  sets: ruleSets,
  crossProject: crossProjectRules,
  perFile: perFileRules,
  changes: changeRules,
  agentsRulesDigests,
};

/** The only ids a verdict may lose when its pin rises. */
export const retiredRules: Readonly<Record<string, number>> = {};

export const latestRulesVersion = latestRulesVersionOf(listEveryRule(checkRules));

/** Every rule id of every rule set, once each, sorted. */
export const ruleIds: readonly string[] = [
  ...new Set(listEveryRule(checkRules).map((rule) => rule.id)),
].sort();

import {
  judgeRecordsLayout,
  judgeSettingsLayout,
  judgeStatusLayout,
} from './rules/records-layout.rule';
import { requireBuildReports } from './rules/builds.rule';
import { requireChangedDocs } from './rules/changes.rule';
import { judgeFiledPlans } from './rules/plans.rule';
import type { PuniRepositoryType } from '@puni-monorepo/shared-checkout';
import { agentsRulesDigests } from './agents-rules';
import {
  type PuniCheckRules,
  latestEpoch,
  type PuniLeveledRule,
  listEveryRule,
  type PuniRepositoryRule,
  type PuniRuleLevel,
} from './finding';
import { forbidFileHeaders } from './rules/code.rule';
import { requireValidWorkflows } from './rules/workflows.rule';
import {
  requireAgents,
  keepAgentsRules,
  requireAgentsIndexLine,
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
import { confineRecordsName, forbidDates, forbidTypedDates } from './rules/history.rule';
import {
  forbidGeneratedIndex,
  limitIndexWords,
  requirePurposes,
  requireReadFirst,
  requireReadWhen,
  requireScope,
  requireSection,
} from './rules/index.rule';
import {
  judgeDocSymbols,
  judgeReadDocSymbols,
  judgeTypedDocSymbols,
  limitPageWords,
  limitTypedPageWords,
} from './rules/wiki.rule';
import { resolveAgentsLinks, resolveLinks, resolveReadLinks } from './rules/links.rule';
import {
  judgeStatusFrontMatter,
  judgeRecordData,
  judgeRecordFrontMatter,
  judgeRecordNames,
  judgeReviewRecords,
  judgeSupersession,
  judgeSupersessionLists,
} from './rules/records.rule';
import {
  judgeDocCommands,
  judgeDocPaths,
  judgeMarkdownCommands,
  judgeMarkdownPaths,
  judgeTypedDocCommands,
  judgeTypedDocPaths,
} from './rules/docs.rule';
import {
  judgeDocLinks,
  judgeDocReferences,
  judgeDocSpans,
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
import {
  matchReadRecordsLocation,
  matchRecordsLocation,
  requireCiGate,
} from './rules/workspace.rule';

const at =
  (level: PuniRuleLevel) =>
  (rule: PuniRepositoryRule): PuniLeveledRule => ({ level, rule });

export const codeRules: readonly PuniLeveledRule[] = [
  ...[
    requireAgents,
    limitAgentsWords,
    requireAgentsIndexLine,
    requireAgentsMapLine,
    ...keepAgentsRules,
    limitStateAgentsHeadings,
    requireClaudeLink,
    requireReadme,
    limitReadmeWords,
    limitIndexWords,
    matchRecordsLocation,
    matchReadRecordsLocation,
    requireCiGate,
    requirePurposes,
    forbidGeneratedIndex,
    requireReadWhen,
    requireReadFirst,
    requireScope,
    requireSection,
    requireValidWorkflows,
  ].map(at('repository')),
  ...[
    forbidDates,
    forbidTypedDates,
    confineRecordsName,
    resolveLinks,
    resolveReadLinks,
    forbidPlaintextSecrets,
    forbidStateAddresses,
    forbidFileHeaders,
    requireProjectTargets,
    judgeMarkdownPaths,
    judgeDocPaths,
    judgeTypedDocPaths,
    judgeMarkdownCommands,
    judgeDocCommands,
    judgeTypedDocCommands,
    limitPageWords,
    limitTypedPageWords,
    judgeDocSymbols,
    judgeReadDocSymbols,
    judgeTypedDocSymbols,
    judgeDocReferences,
    judgeTypedDocReferences,
    judgeDocSpans,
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
  judgeRecordsLayout,
  judgeStatusLayout,
  judgeSettingsLayout,
  judgeRecordNames,
  judgeRecordFrontMatter,
  judgeStatusFrontMatter,
  judgeRecordData,
  judgeFiledPlans,
  judgeReviewRecords,
  judgeSupersession,
  judgeSupersessionLists,
  requireBuildReports,
  judgeRecordsDocTypes,
  forbidPlaintextSecrets,
  forbidRecordsAddresses,
].map(at('repository'));

export const ruleSets: Readonly<Record<PuniRepositoryType, readonly PuniLeveledRule[]>> = {
  'system-state': codeRules,
  'system-records': recordsRules,
};

export const crossProjectRules: readonly PuniRepositoryRule[] = [
  resolveLinks,
  resolveReadLinks,
  judgeMarkdownPaths,
  judgeDocPaths,
  judgeTypedDocPaths,
  judgeDocSymbols,
  judgeReadDocSymbols,
  judgeTypedDocSymbols,
  judgeDocReferences,
  judgeTypedDocReferences,
  judgeDocSpans,
  judgeTypedDocSpans,
  judgeDocLinks,
  judgeEntryKinds,
];

export const secretRules: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>> = {
  'system-state': [forbidPlaintextSecrets, forbidStateAddresses],
  'system-records': [forbidPlaintextSecrets, forbidRecordsAddresses],
};

export const changeRules: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>> = {
  'system-state': [requireChangedDocs],
  'system-records': [],
};

export const checkRules: PuniCheckRules = {
  sets: ruleSets,
  crossProject: crossProjectRules,
  secrets: secretRules,
  changes: changeRules,
  agentsRulesDigests,
};

/** The only ids a verdict may lose when its pin rises. */
export const retiredRules: Readonly<Record<string, number>> = { 'index.section': 4 };

export const latestRulesEpoch = latestEpoch(listEveryRule(checkRules));

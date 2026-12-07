import {
  judgePlanningLayout,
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
  agentsExists,
  agentsKeepRules,
  agentsNamesIndex,
  agentsNamesMap,
  agentsWords,
  claudeLinksAgents,
  readmeExists,
  readmeWords,
  recordsAgentsHeadings,
  stateAgentsHeadings,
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

/**
 * The rules for a `system-state` repository. Entry files, the map (its sources, which the root
 * project's check reads across every project, its purposes, its budget and a leftover generated
 * index) and the CI workflow are repository-level; the per-file and per-project rules are project-level.
 */
export const codeRules: readonly PuniLeveledRule[] = [
  ...[
    agentsExists,
    agentsWords,
    agentsNamesIndex,
    agentsNamesMap,
    ...agentsKeepRules,
    stateAgentsHeadings,
    claudeLinksAgents,
    readmeExists,
    readmeWords,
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

/** The rules for the `system-records` repository, which is judged whole. */
export const recordsRules: readonly PuniLeveledRule[] = [
  agentsExists,
  claudeLinksAgents,
  agentsWords,
  recordsAgentsHeadings,
  judgeEntryKinds,
  resolveAgentsLinks,
  judgeRecordsLayout,
  judgePlanningLayout,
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

/** The rule set `puni burokrat check` applies to each repository type. */
export const ruleSets: Readonly<Record<PuniRepositoryType, readonly PuniLeveledRule[]>> = {
  'system-state': codeRules,
  'system-records': recordsRules,
};

/**
 * The rules `check --cross-project-links` applies over every file of a `system-state`
 * repository, judging only the references that leave the linking file's project (a symlink's
 * target among them), and the symbols documentation names, which a project check leaves to
 * this run.
 */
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

/**
 * The rules judging what a commit makes public, by the type of the repository judged: its
 * credentials and its addresses. `check --staged` applies them to the staged files as the git
 * index holds them, and `check --commits` to what each commit of a range adds and to its message;
 * either reads a symlink as its target text, as git holds it. Neither judges entry kinds: a
 * staged gitlink has no text and is not listed, and what a symlink points at is a state of the
 * tree, which `entries.kind` judges in every other run.
 */
export const secretRules: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>> = {
  'system-state': [forbidPlaintextSecrets, forbidStateAddresses],
  'system-records': [forbidPlaintextSecrets, forbidRecordsAddresses],
};

/** The rules judging what each commit of `check --commits` changes, by the type of the repository judged. */
export const changeRules: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>> = {
  'system-state': [requireChangedDocs],
  'system-records': [],
};

/** Every rule `puni burokrat check` judges by, as the module supplies it. */
export const checkRules: PuniCheckRules = {
  sets: ruleSets,
  crossProject: crossProjectRules,
  secrets: secretRules,
  changes: changeRules,
  agentsRulesDigests,
};

/**
 * The rule objects ended by an `until` with no successor, by id, at that epoch: the only ids a
 * repository's verdict may lose when it raises its pin. A deleted rule is a loosening and is not
 * listed.
 */
export const retiredRules: Readonly<Record<string, number>> = { 'index.section': 4 };

/** The latest rules epoch of {@link checkRules}. */
export const latestRulesEpoch = latestEpoch(listEveryRule(checkRules));

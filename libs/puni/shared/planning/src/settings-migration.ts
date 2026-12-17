import { dirname, join } from 'node:path';
import type { PuniRepositoryPairsRequirements } from '@puni-monorepo/shared-checkout';
import { PuniPlanningSettingsRefused } from './failures';
import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { PuniPlanningSettingsResolver, PuniResolvedPlanningSettings } from './contract';
import { legacyOwnerPolicy } from './plan-compatibility';
import { planSettings, type PuniPlanSettings } from './plan-settings';
import { settingsDirectory } from './settings-definition';
import { settingsObject } from './settings-layer';
import { strictnessLevels } from './settings-report';

const plan = settingsDirectory('plan');
const build = settingsDirectory('build');
const named = ['afk', 'interactive', 'lean'].map((name) => plan + name + '.json');
const defaultPath = plan + 'default.json';
const defaultPolicy = {
  schemaVersion: 2,
  strictness: 'standard',
  owner: {
    finalAcceptance: 'conditional-waiver',
    decidePointsWhenAbsent: true,
    requireInterviewApproval: false,
    reviewDelegatedDecisionWhen: { impactAtLeastPercent: 70, confidenceBelowPercent: 70 },
  },
};
const additions = new Map<string, object>([
  [defaultPath, defaultPolicy],
  ...strictnessLevels.map(
    (strictness) => [build + strictness + '.json', { schemaVersion: 2, strictness }] as const,
  ),
]);

/** Resolve optional workflow fields with the defaults for unversioned settings. */
function routing(values: PuniPlanSettings) {
  return {
    ...values,
    stress: {
      minConfidence: 0,
      ...values.stress,
      bySize: { small: false, normal: true, risky: true, ...values.stress.bySize },
    },
    ask: {
      confidence: values.ask?.confidence ?? 80,
      rounds: { small: 1, normal: 3, risky: 3, ...values.ask?.rounds },
    },
    review: { lowImpactPointsAfter: 3, lowImpactBelow: 80, maxReviews: 8, ...values.review },
  };
}

function migratedPreset(values: PuniPlanSettings) {
  const { stress, ask, review } = routing(values);
  return {
    schemaVersion: 2,
    strictness: 'standard',
    migrationCompatibility: 'preserve-legacy',
    owner: legacyOwnerPolicy(values),
    sizing: { normalAtImpactPercent: stress.ownerAt },
    points: {
      settle: stress.resolve,
      onlyNoteImpactBelowPercent: stress.minImpact,
      onlyNoteConfidenceBelowPercent: stress.minConfidence,
      askOwnerAtImpactPercent: stress.ownerAt,
      autoChooseAtConfidencePercent: stress.agentFrom,
    },
    interview: {
      stopAtPlanConfidencePercent: ask.confidence,
      maxQuestionRoundsBySize: ask.rounds,
    },
    stressDiscovery: { runForSize: stress.bySize },
    draft: { maxAutomaticChangePasses: stress.rounds },
    verification: {
      maxDiscretionaryRoundsBySize: { small: 'unlimited', normal: 'unlimited', risky: 'unlimited' },
      onlyNoteNewFindingsBelowImpactPercent: 0,
      recheck: 'full-draft',
    },
    scoring: { reuseUnchangedPoints: false },
    agentBudget: {
      askOwnerAfterCalls: 'unlimited',
      askOwnerAfterHours: values.autonomy?.budget?.hours ?? 'unlimited',
    },
    ownerReview: {
      dropNewUntracedPoints: {
        afterCompletedReviews: review.lowImpactPointsAfter,
        impactBelowPercent: review.lowImpactBelow,
      },
      maxRoundsBeforeDeciding: review.maxReviews,
    },
    leaf: values.leaf,
    publish: values.publish,
  };
}

/** The records commit and complete preset inventory used to validate a migration. */
interface PuniMigrationSource {
  commit: string;
  files: readonly { path: string; contents: string | null }[];
}

/** Include expected absences so occupying a destination invalidates the preview. */
const migrationPaths = [...named, ...additions.keys()];
/**
 * The preview digest covers each path, its exact source text (null for an expected absence)
 * and its projected text. AFK, interactive and lean keep their approval and risk routing
 * until the owner selects a level. The committed default supplies the new authority grant.
 * Each new build file selects a shipped level so its consumer inherits the level's limits.
 */
function projectedPresetFiles(
  resolver: PuniPlanningSettingsResolver,
  root: string,
  source: PuniMigrationSource,
) {
  return source.files.map(({ path, contents }) => {
    let projected: string;
    const addition = additions.get(path);
    if (addition) {
      if (
        contents !== null &&
        canonicalJson(settingsObject(path.startsWith(plan) ? 'plan' : 'build', path, contents)) !==
          canonicalJson(addition)
      )
        return refuseCall('Migration destination already has a different policy: ' + path);
      projected = contents ?? JSON.stringify(addition, null, 2) + '\n';
    } else if (contents === null) {
      return refuseCall('Missing live preset ' + path + '. Make a new preview.');
    } else if (
      path.startsWith(plan) &&
      !('schemaVersion' in settingsObject('plan', path, contents))
    ) {
      if (!named.includes(path)) return refuseCall('No compatibility translation for ' + path);
      const { values } = resolver.resolve({
        root,
        commit: source.commit,
        settings: path,
        definition: planSettings,
      });
      projected = JSON.stringify(migratedPreset(values), null, 2) + '\n';
    } else projected = contents;
    return { path, contents, projected };
  });
}

function effectiveRouting(
  resolved: PuniResolvedPlanningSettings<PuniPlanSettings>,
  size: 'small' | 'normal' | 'risky',
) {
  const policy = resolved.strictnessSettings;
  return {
    values: routing(resolved.values),
    owner: policy?.owner ?? legacyOwnerPolicy(resolved.values),
    budget: policy?.agentBudget ?? {
      askOwnerAfterCalls: 'unlimited',
      askOwnerAfterHours: resolved.values.autonomy?.budget?.hours ?? 'unlimited',
    },
    discretionaryRounds: policy?.verification.maxDiscretionaryRoundsBySize[size] ?? 'unlimited',
    budgetTiming: !policy || policy.migrationCompatibility ? 'delegated route' : 'before dispatch',
    riskFloor: !policy || policy.migrationCompatibility ? 'legacy' : 'level',
  };
}

/** Compare effective named-preset behavior and report the selected default and build policies. */
function checkedMigrationBehavior(
  resolver: PuniPlanningSettingsResolver,
  source: { root: string; commit: string },
  candidate: { root: string; commit: string },
  paths: readonly string[],
) {
  const at = (pin: typeof source, settings: string, size: 'normal' | 'small' | 'risky') =>
    resolver.resolve({ ...pin, definition: planSettings, settings, size });
  const plans = [
    ...paths.filter((path) => path.startsWith(plan) && path !== defaultPath),
    'quick',
  ].flatMap((settings) =>
    (['small', 'normal', 'risky'] as const).map((size) => {
      const before = at(source, settings, size);
      const after = at(candidate, settings, size);
      const original = effectiveRouting(before, size);
      const projected = effectiveRouting(after, size);
      if (canonicalJson(original) !== canonicalJson(projected))
        return refuseCall('Projected ' + size + ' routing differs for ' + settings);
      return { settings, size, original, projected };
    }),
  );
  return {
    plans,
    defaultPolicy: {
      original: at(source, 'default', 'normal'),
      projected: at(candidate, 'default', 'normal'),
      strict: resolver.resolve({ ...candidate, definition: planSettings, strictness: 'strict' })
        .strictnessSettings?.owner,
    },
    builds: paths
      .filter((path) => path.startsWith(build))
      .map((settings) => ({
        settings,
        projected: resolver.resolveBuild({ ...candidate, settings }).strictnessSettings,
      })),
  };
}

interface MigrationHost extends PuniRepositoryPairsRequirements {
  planningSettings: PuniPlanningSettingsResolver;
  createCandidateDirectory(): string;
  removeCandidate(directory: string): void;
  runGitCommand: (root: string, args: string[], env?: Record<string, string>) => string;
}

/** Apply binds the retained candidate to both identifiers returned by preview. */
export interface PuniSettingsMigrationInput {
  isApplying: boolean;
  commit?: string | undefined;
  digest?: string | undefined;
}

function inventory({ fileSystem, git }: MigrationHost, root: string) {
  const head = git.readFullHead(root);
  if ('failure' in head) return refuseCall(head.failure);
  const commit = head.text;
  const listed = git.listCommittedFiles(root, commit);
  if ('failure' in listed) return refuseCall(listed.failure);
  const paths = new Set(migrationPaths);
  for (const path of listed.files)
    if (path.startsWith(plan) || path.startsWith(build)) paths.add(path);
  for (const directory of ['nav', 'nav/settings', plan.slice(0, -1), build.slice(0, -1)]) {
    const absolute = join(root, directory);
    const kind = fileSystem.stat(absolute, 'no-follow');
    if (kind === 'absent') continue;
    if (kind !== 'directory')
      return refuseCall(directory + ' must be a directory. Make a new preview.');
    if (directory + '/' === plan || directory + '/' === build)
      for (const entry of fileSystem.list(absolute)) paths.add(directory + '/' + entry.name);
  }
  const files = [...paths].sort().map((path) => {
    const file = git.readCommittedText(root, commit, path);
    if ('failure' in file) return refuseCall(file.failure);
    const absolute = join(root, path);
    const kind = fileSystem.stat(absolute, 'no-follow');
    if ('text' in file && kind === 'file') {
      if (fileSystem.readText(absolute) !== file.text)
        return refuseCall('Changed preset ' + path + '. Make a new preview.');
      return { path, contents: file.text };
    }
    if ('absent' in file && kind === 'absent' && migrationPaths.includes(path))
      return { path, contents: null };
    return refuseCall(
      'Missing, occupied or changed preset ' +
        path +
        '. Restore or commit the input and make a new preview.',
    );
  });
  const altered = git.listAltered(root, [plan.slice(0, -1), build.slice(0, -1)]);
  if ('failure' in altered) return refuseCall(altered.failure);
  if (altered.files.length)
    return refuseCall('Changed preset ' + altered.files.join(', ') + '. Make a new preview.');
  return { commit, files };
}

/**
 * Run `navigator settings migrate` from the system-state checkout to preview the records HEAD. Supply
 * `--apply --commit <commit> --digest <digest>` from that JSON report to retain the checked
 * detached checkout for publication. Its HEAD is the candidate commit. An empty changes list
 * means all destinations already exist in their checked form. Each attempt owns a fresh
 * temporary checkout. After interruption, repeat the command with a current preview.
 * A null source is a checked absence. The digest binds both sides of every file projection.
 */
export function createSettingsMigration(host: MigrationHost) {
  const { runGitCommand } = host;
  return (cwd: string, input: PuniSettingsMigrationInput) => {
    const found = host.checkoutRegistry.locate(cwd);
    const { root } = host.checkoutRegistry.resolve(found, 'system-records');
    try {
      const source = inventory(host, root);
      if (input.isApplying && source.commit !== input.commit)
        return refuseCall('Records commit differs. Make a new preview.');
      if (!input.isApplying && (input.commit !== undefined || input.digest !== undefined))
        return refuseCall('Use --apply with the preview commit and digest.');
      const files = projectedPresetFiles(host.planningSettings, root, source);
      const digest = sha256(canonicalJson(files));
      if (input.isApplying && digest !== input.digest)
        return refuseCall('Inventory digest differs. Make a new preview.');
      const changes = files
        .filter((file) => file.contents !== file.projected)
        .map((file) => file.path);
      const candidate = host.createCandidateDirectory();
      let isRetained = false;
      try {
        const format = runGitCommand(root, ['rev-parse', '--show-object-format']);
        runGitCommand(candidate, ['init', '--template=', '--object-format=' + format]);
        const gitPath = (name: string) =>
          runGitCommand(root, ['rev-parse', '--path-format=absolute', '--git-path', name]);
        const borrowedObjects = join(candidate, '.git/source-objects');
        host.fileSystem.makeLink(borrowedObjects, gitPath('objects'));
        const alternates = join(candidate, '.git/objects/info/alternates');
        host.fileSystem.write(alternates, '../source-objects\n');
        const shallow = gitPath('shallow');
        if (host.fileSystem.exists(shallow))
          host.fileSystem.write(join(candidate, '.git/shallow'), host.fileSystem.readText(shallow));
        runGitCommand(candidate, ['checkout', '--detach', source.commit]);
        if (canonicalJson(inventory(host, candidate)) !== canonicalJson(source))
          return refuseCall('Candidate checkout differs from the preview source.');
        for (const { path, contents, projected } of files) {
          if (contents === projected) continue;
          host.fileSystem.makeDirectory(join(candidate, dirname(path)));
          host.fileSystem.write(join(candidate, path), projected);
        }
        if (changes.length > 0) {
          runGitCommand(candidate, ['add', '--', ...changes]);
          const date = runGitCommand(candidate, ['show', '-s', '--format=%cI', source.commit]);
          runGitCommand(
            candidate,
            ['commit', '--no-gpg-sign', '-m', 'Migrate live workflow settings', '--', ...changes],
            {
              GIT_AUTHOR_NAME: 'PUNI',
              GIT_COMMITTER_NAME: 'PUNI',
              GIT_AUTHOR_EMAIL: 'puni',
              GIT_COMMITTER_EMAIL: 'puni',
              GIT_AUTHOR_DATE: date,
              GIT_COMMITTER_DATE: date,
            },
          );
        }
        const revision = runGitCommand(candidate, ['rev-parse', 'HEAD']);
        const diff = runGitCommand(candidate, [
          'diff',
          '--no-renames',
          '--name-only',
          '-z',
          source.commit,
          revision,
        ]);
        if (diff !== changes.map((path) => path + '\0').join(''))
          return refuseCall('Candidate changed paths outside the preview.');
        const checked = inventory(host, candidate);
        if (
          canonicalJson(checked.files) !==
          canonicalJson(files.map(({ path, projected }) => ({ path, contents: projected })))
        )
          return refuseCall('Candidate does not contain the projected files.');
        const behavior = checkedMigrationBehavior(
          host.planningSettings,
          { root, commit: source.commit },
          { root: candidate, commit: revision },
          files.map(({ path }) => path),
        );
        if (input.isApplying) {
          // Make the retained checkout readable after the source repository prunes old objects.
          runGitCommand(candidate, ['repack', '-a', '-d']);
          host.fileSystem.remove(alternates);
          host.fileSystem.remove(borrowedObjects);
          runGitCommand(candidate, ['fsck', '--connectivity-only', '--no-dangling', revision]);
        }
        if (canonicalJson(source) !== canonicalJson(inventory(host, root)))
          return refuseCall('Records changed during validation. Make a new preview.');
        isRetained = input.isApplying;
        return {
          commit: source.commit,
          digest,
          files,
          changes,
          behavior,
          ...(isRetained ? { candidate, revision } : {}),
        };
      } finally {
        if (!isRetained) host.removeCandidate(candidate);
      }
    } catch (caught) {
      if (caught instanceof PuniPlanningSettingsRefused) return refuseCall(caught.message, caught);
      throw caught;
    }
  };
}

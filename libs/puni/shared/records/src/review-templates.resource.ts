import { join } from 'node:path';
import {
  compareBytes,
  glossaryPath,
  isRecord,
  parseJson,
  requireOnlyKeys,
} from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { planCriteria } from '@puni-monorepo/shared-points';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import {
  type PuniReviewTemplate,
  type PuniReviewTemplateReference,
  type PuniReviewTemplates,
  stressTemplateId,
} from './contract';
import { PuniReviewTemplateFailed } from './failures';
import { parseReviewCriteria, type PuniReviewCriterion } from './review-record';

const templateDirectory = 'puni-assessments';
const localTemplateId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const templateVersion = /^[1-9][0-9]*$/u;

const codeQuality: PuniReviewTemplate = {
  id: 'code-quality',
  version: '1',
  criteria: [
    {
      id: 'correctness',
      goal: 'Preserve the intended behavior across supported inputs and failure paths.',
    },
    {
      id: 'maintainability',
      goal: 'Make the behavior and ownership of the affected code clear to its maintainers.',
    },
    {
      id: 'verification',
      goal: 'Exercise the behavior that could regress through an ordinary entry point.',
    },
    {
      id: 'comments',
      goal: 'Say in comments only what the names, types and tests cannot.',
      guidance:
        'A doc comment holds why, a unit or format no name or type carries, an invariant, failure or absence behavior, or a needed link; flag one that paraphrases its name.',
    },
  ],
};

const namingGuidance =
  "A function that changes something is an imperative verb; one that returns a value is named by that value (linksOf, sortedRoutes). A boolean reads as an assertion (isEmpty, waitsForOwner). An argument the call site cannot tell apart, such as a bare true, is a string-literal value or an options field. Name by role, not type; no needless word, no abbreviation that is not a term of the trade; keep a word's established meaning and the code's precedent. An API that cannot be named or described simply is itself a finding.";

/** The Swift API Design Guidelines, adapted to TypeScript. */
const naming: PuniReviewCriterion = {
  id: 'naming',
  goal: 'Make each use site clear without opening the declaration: a call says what it does and to what.',
  guidance: namingGuidance,
};

/**
 * {@link codeQuality} with {@link naming}. Swift's doc comment on every declaration is left out:
 * `comments` keeps a doc comment only where a name and type cannot speak.
 */
const codeQuality2: PuniReviewTemplate = {
  ...codeQuality,
  version: '2',
  criteria: [...codeQuality.criteria, naming],
};

/** {@link codeQuality2} whose `naming` also reads shared concepts against a glossary, where one is kept. */
const codeQuality3: PuniReviewTemplate = {
  ...codeQuality,
  version: '3',
  criteria: [
    ...codeQuality.criteria,
    {
      ...naming,
      guidance: `${namingGuidance} Where the repository keeps a glossary (${glossaryPath}, printed by \`puni burokrat wiki glossary <term>\`), look up each shared concept that a changed public name or page names, and flag a synonym standing for a term or its aliases, a term used in a meaning other than its entry gives, a new shared concept with no entry, and an entry the change makes untrue without updating it.`,
    },
  ],
};

/** A team replaces it by filing `puni-assessments/stress/2.json`, whose criteria win as the higher version. */
const stress: PuniReviewTemplate = { id: stressTemplateId, version: '1', criteria: planCriteria };

/** A team's file of the same id and version replaces one. */
const bundled: readonly PuniReviewTemplate[] = [codeQuality, codeQuality2, codeQuality3, stress];

const bundledAs = (id: string, version: string): PuniReviewTemplate | undefined =>
  bundled.find((template) => template.id === id && template.version === version);

function failTemplate(reason: string, cause?: unknown): never {
  throw new PuniReviewTemplateFailed({
    details: { reason },
    ...(cause === undefined ? {} : { cause }),
  });
}

function byVersion(left: PuniReviewTemplateReference, right: PuniReviewTemplateReference): number {
  return left.version.length - right.version.length || compareBytes(left.version, right.version);
}

export function createReviewTemplates({
  fileSystem,
}: {
  readonly fileSystem: PuniFileSystem;
}): PuniReviewTemplates {
  function readPath<Value>(path: string, read: () => Value): Value {
    try {
      return read();
    } catch (cause) {
      return failTemplate(`cannot read ${path}: ${describeCause(cause)}`, cause);
    }
  }

  function local(root: string): PuniReviewTemplateReference[] {
    const directory = join(root, templateDirectory);
    const kind = readPath(directory, () => fileSystem.stat(directory, 'no-follow'));
    if (kind === 'absent') return [];
    if (kind !== 'directory') failTemplate(`${templateDirectory} must be a directory`);
    return readPath(directory, () => fileSystem.list(directory)).flatMap((entry) => {
      if (!localTemplateId.test(entry.name)) return [];
      if (entry.kind !== 'directory')
        failTemplate(`${templateDirectory}/${entry.name} must be a directory`);
      const template = join(directory, entry.name);
      return readPath(template, () => fileSystem.list(template)).flatMap((file) => {
        if (!file.name.endsWith('.json')) return [];
        const version = file.name.slice(0, -5);
        if (!templateVersion.test(version) || file.kind !== 'file') {
          failTemplate(
            `${templateDirectory}/${entry.name}/${file.name} must be a regular JSON file named by a positive integer version`,
          );
        }
        return [{ id: entry.name, version }];
      });
    });
  }

  function list(root: string): PuniReviewTemplateReference[] {
    const team = local(root);
    const shipped = bundled
      .filter(({ id, version }) => !team.some((own) => own.id === id && own.version === version))
      .map(({ id, version }) => ({ id, version }));
    return [...shipped, ...team].sort(
      (left, right) => compareBytes(left.id, right.id) || byVersion(left, right),
    );
  }

  return {
    list,
    load(root, id, version) {
      const reference = list(root).findLast(
        (entry) => entry.id === id && (version === undefined || entry.version === version),
      );
      if (reference === undefined)
        failTemplate(
          `assessment template ${id}${version === undefined ? '' : `@${version}`} was not found`,
        );
      const isTeams = local(root).some(
        (own) => own.id === reference.id && own.version === reference.version,
      );
      const shipped = bundledAs(reference.id, reference.version);
      if (shipped !== undefined && !isTeams) return shipped;
      const path = join(root, templateDirectory, reference.id, `${reference.version}.json`);
      const parsed = parseJson(readPath(path, () => fileSystem.readText(path)));
      if ('problem' in parsed) failTemplate(`${path} ${parsed.problem}`);
      const value = parsed.value;
      if (!isRecord(value)) failTemplate(`${path} must contain an object with criteria`);
      requireOnlyKeys(value, ['criteria'], path, failTemplate);
      try {
        return { ...reference, criteria: parseReviewCriteria(value['criteria']) };
      } catch (cause) {
        failTemplate(`${path}: ${describeCause(cause)}`, cause);
      }
    },
  };
}

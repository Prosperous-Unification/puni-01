import { posix } from 'node:path';
import {
  type PuniCheckoutFiles,
  isRecord,
  judgeReadWhen,
  leavesRoot,
  type PuniMapProject,
  projectNameOf,
  partitionSegmentPattern,
  type PuniProjectFile,
  type PuniMapProjectsReading,
  type PuniProjectSource,
  readProjectFiles,
  readWhenRemedy,
  repositoryScope,
  type PuniMapSourceDefect,
} from '@puni-monorepo/shared-checkout';
import {
  invalidJsonRemedy,
  missingDirectoryRemedy,
  nameRemedy,
  nxPlacementHint,
  readFirstRemedy,
  scopeRemedy,
} from './remedies';

export const metadataIndexRulesVersion = 2;

type Reading = { readonly project: PuniMapProject } | { readonly defect: PuniMapSourceDefect };

const remedies = {
  'read-when': readWhenRemedy,
  'read-first': readFirstRemedy,
  scope: scopeRemedy,
} as const;

function defectOf(
  topic: keyof typeof remedies,
  path: string,
  message: string,
  remedy: string = remedies[topic],
): Reading {
  return { defect: { topic, path, message, remedy } };
}

function judgeReadFirst(
  files: PuniCheckoutFiles,
  directory: string,
  readFirst: string,
): string | undefined {
  if (posix.isAbsolute(readFirst) || /^[A-Za-z]:|\\/u.test(readFirst)) {
    return 'must be a relative POSIX path';
  }
  const inside = posix.relative(directory, posix.join(directory, readFirst));
  if (inside === '' || leavesRoot(inside)) {
    return 'must stay inside the project';
  }
  const kind = files.describe(posix.join(directory, inside));
  if (kind === 'absent') return 'names a missing file';
  return kind === 'file' ? undefined : 'must name a regular file';
}

function readIndex(
  name: string,
  index: unknown,
  tags: unknown,
): { readonly index: readonly string[] } | { readonly problem: string } {
  if (index !== undefined) {
    const valid =
      Array.isArray(index) &&
      index.length > 0 &&
      index.every(
        (segment) => typeof segment === 'string' && partitionSegmentPattern.test(segment),
      );
    return valid
      ? { index: index.map(String) }
      : {
          problem: `project ${name} metadata.index must be a non-empty array of lower-case partition segments`,
        };
  }
  const listed: readonly unknown[] = Array.isArray(tags) ? tags : [];
  const scopes = listed.flatMap((tag) =>
    typeof tag === 'string' && tag.startsWith('scope:') ? [tag.slice('scope:'.length)] : [],
  );
  const [scope, ...others] = scopes;
  if (scope === undefined) return { problem: `project ${name} has no scope:<name> tag` };
  if (others.length > 0) {
    return { problem: `project ${name} has ${String(scopes.length)} scope tags; one is allowed` };
  }
  if (!partitionSegmentPattern.test(scope)) {
    return { problem: `project ${name} tag scope:${scope} cannot name a partition` };
  }
  return { index: [scope] };
}

function readProject(
  files: PuniCheckoutFiles,
  file: PuniProjectFile,
  rulesVersion: number,
): Reading[] {
  const { path, directory } = file;
  if ('problem' in file) return [defectOf('read-when', path, file.problem, invalidJsonRemedy)];
  const name = projectNameOf(file);
  if (name === undefined) return [defectOf('read-when', path, 'has no name', nameRemedy)];
  const metadata = isRecord(file.json['metadata']) ? file.json['metadata'] : {};
  const defects: Reading[] = [];
  const readWhen = metadata['readWhen'];
  if (typeof readWhen !== 'string' || readWhen === '') {
    defects.push(defectOf('read-when', path, `project ${name} has no metadata.readWhen`));
  } else {
    const problem = judgeReadWhen(readWhen);
    if (problem !== undefined) {
      defects.push(defectOf('read-when', path, `project ${name} metadata.readWhen ${problem}`));
    }
  }
  const readFirst = metadata['readFirst'];
  const readFirstProblem =
    typeof readFirst !== 'string' || readFirst === ''
      ? 'is missing'
      : judgeReadFirst(files, directory, readFirst);
  if (readFirstProblem !== undefined) {
    defects.push(
      defectOf('read-first', path, `project ${name} metadata.readFirst ${readFirstProblem}`),
    );
  }
  const declared = rulesVersion >= metadataIndexRulesVersion ? metadata['index'] : undefined;
  const index = readIndex(name, declared, file.json['tags']);
  if ('problem' in index) defects.push(defectOf('scope', path, index.problem));
  if (
    defects.length > 0 ||
    typeof readWhen !== 'string' ||
    typeof readFirst !== 'string' ||
    !('index' in index)
  ) {
    return defects;
  }
  const project = {
    name,
    root: directory,
    index: index.index,
    readWhen,
    readFirst: posix.join(directory, readFirst),
  };
  return [{ project }];
}

/** A repository without `nx.json` holds no code, so it needs neither `apps/` nor `libs/`. */
export function createNxProjectSource(): PuniProjectSource {
  return {
    placementHint: nxPlacementHint,
    readProjects(files, rulesVersion): PuniMapProjectsReading {
      const readings: Reading[] = [];
      const projectFiles = readProjectFiles(files, repositoryScope);
      const isWorkspace = files.exists('nx.json');
      for (const top of ['apps', 'libs']) {
        if (!files.exists(top)) {
          if (isWorkspace) {
            readings.push(
              defectOf('read-when', top, 'directory is missing', missingDirectoryRemedy(top)),
            );
          }
          continue;
        }
        for (const file of projectFiles) {
          if (file.path.startsWith(`${top}/`))
            readings.push(...readProject(files, file, rulesVersion));
        }
      }
      return {
        projects: readings.flatMap((reading) => ('project' in reading ? [reading.project] : [])),
        defects: readings.flatMap((reading) => ('defect' in reading ? [reading.defect] : [])),
      };
    },
  };
}

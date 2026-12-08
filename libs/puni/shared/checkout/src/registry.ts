import { posix } from 'node:path';
import { PuniRegistryInvalid } from './failures';
import { describeValue, isRecord, parseJson, requireOnlyKeys } from './json';
import { formatJson } from './json-format';
import { isPartitionPath } from './partition-path';

export const thisRepoTypeKey = 'this-repo-type';

export const allReposKey = 'all-repos';

export const rulesVersionKey = 'rules-version';

/**
 * The key older puni pinned the rules version under. A puni.json holding only it is read as if it
 * held `rules-version`; `puni burokrat repo upgrade` rewrites it, and holding both is refused.
 */
export const legacyRulesVersionKey = 'rules';

export type PuniRulesVersionKey = typeof rulesVersionKey | typeof legacyRulesVersionKey;

export const extensionKeyPrefix = 'x-';
/** Each partition path the map shows, to the phrase completing "Read this when …" that sends an agent there. */
export const partitionReadWhenKey = 'this-repo-partition-read-when';

/** Each listed once in `all-repos`, and all required. */
export const repositoryTypes = ['system-state', 'system-records'] as const;

export type PuniRepositoryType = (typeof repositoryTypes)[number];

export const remoteTypes = ['github'] as const;

export const githubUrlPattern =
  /^https:\/\/github\.com\/[A-Za-z0-9-]+\/(?![^/]*\.git$)[A-Za-z0-9._-]+$/u;

export interface PuniRepositoryRemote {
  readonly type: (typeof remoteTypes)[number];
  readonly url: string;
}

export interface PuniRepositoryEntry {
  readonly type: PuniRepositoryType;
  readonly remote: PuniRepositoryRemote;
}

export interface PuniRepositoryRegistry {
  readonly thisType: PuniRepositoryType;
  /** `puni burokrat check` applies only the rules introduced at or before it. */
  readonly rulesVersion: number;
  /** The key puni.json pins {@link rulesVersion} under. */
  readonly rulesVersionKey: PuniRulesVersionKey;
  readonly repos: Readonly<Record<PuniRepositoryType, PuniRepositoryEntry>>;
  readonly partitionReadWhen: ReadonlyMap<string, string>;
}

export interface PuniRegisteredRepository {
  readonly root: string;
  readonly type: PuniRepositoryType;
  readonly registry: PuniRepositoryRegistry;
}

function isRepositoryType(value: unknown): value is PuniRepositoryType {
  return repositoryTypes.some((type) => type === value);
}

export function repositoryNameOf(entry: PuniRepositoryEntry): string {
  return posix.basename(entry.remote.url);
}

type Refuse = (problem: string) => never;

function readRemote(value: unknown, where: string, refuse: Refuse): PuniRepositoryRemote {
  if (!isRecord(value)) return refuse(`${where} is ${describeValue(value)}; expected an object`);
  requireOnlyKeys(value, ['type', 'url'], where, refuse);
  const type = remoteTypes.find((candidate) => candidate === value['type']);
  if (type === undefined) {
    refuse(
      `${where}.type is ${describeValue(value['type'])}; expected one of ${remoteTypes.join(', ')}`,
    );
  }
  const url = value['url'];
  if (typeof url !== 'string' || !githubUrlPattern.test(url)) {
    refuse(
      `${where}.url is ${describeValue(url)}; expected https://github.com/<owner>/<name> with no trailing slash or .git`,
    );
  }
  return { type, url };
}

function readEntry(value: unknown, where: string, refuse: Refuse): PuniRepositoryEntry {
  if (!isRecord(value)) return refuse(`${where} is ${describeValue(value)}; expected an object`);
  requireOnlyKeys(value, ['type', 'remote'], where, refuse);
  const type = value['type'];
  if (!isRepositoryType(type)) {
    refuse(
      `${where}.type is ${describeValue(type)}; expected one of ${repositoryTypes.join(', ')}`,
    );
  }
  return { type, remote: readRemote(value['remote'], `${where}.remote`, refuse) };
}

function readPartitionReadWhen(value: unknown, refuse: Refuse): ReadonlyMap<string, string> {
  if (value === undefined) return new Map();
  if (!isRecord(value))
    return refuse(`${partitionReadWhenKey} is ${describeValue(value)}; expected an object`);
  return new Map(
    Object.entries(value).map(([path, purpose]): [string, string] => {
      if (!isPartitionPath(path)) {
        refuse(
          `${partitionReadWhenKey} key ${JSON.stringify(path)} is no partition path; expected lower-case segments joined by /`,
        );
      }
      if (typeof purpose !== 'string' || purpose === '') {
        refuse(
          `${partitionReadWhenKey}.${path} is ${describeValue(purpose)}; expected a non-empty string`,
        );
      }
      return [path, purpose];
    }),
  );
}

export function parseRegistry(text: string, file: string): PuniRepositoryRegistry {
  return readRegistryDocument(text, file).registry;
}

function readRegistryDocument(
  text: string,
  file: string,
): {
  readonly document: Readonly<Record<string, unknown>>;
  readonly registry: PuniRepositoryRegistry;
} {
  const refuse = (problem: string, cause?: unknown): never => {
    const details = { rule: 'repository.config', path: 'puni.json', file, problem } as const;
    throw cause === undefined
      ? new PuniRegistryInvalid({ details })
      : new PuniRegistryInvalid({ details, cause });
  };
  const read = parseJson(text);
  if ('problem' in read) return refuse(read.problem, read.cause);
  const parsed = read.value;
  if (!isRecord(parsed)) return refuse('is not a JSON object');
  requireOnlyKeys(
    Object.fromEntries(
      Object.entries(parsed).filter(([key]) => !key.startsWith(extensionKeyPrefix)),
    ),
    [thisRepoTypeKey, rulesVersionKey, legacyRulesVersionKey, allReposKey, partitionReadWhenKey],
    '',
    (problem) =>
      refuse(
        `${problem} and keys starting ${extensionKeyPrefix} (or upgrade puni, if a newer puni wrote them)`,
      ),
  );
  const list = parsed[allReposKey];
  if (!Array.isArray(list) || list.length === 0) {
    return refuse(`${allReposKey} is ${describeValue(list)}; expected a non-empty array`);
  }
  const entries = list.map((value: unknown, index) =>
    readEntry(value, `${allReposKey}[${String(index)}]`, refuse),
  );
  const byType = new Map<PuniRepositoryType, PuniRepositoryEntry>();
  for (const [index, entry] of entries.entries()) {
    if (byType.has(entry.type)) {
      refuse(
        `${allReposKey}[${String(index)}].type ${entry.type} is listed twice; each type appears once`,
      );
    }
    byType.set(entry.type, entry);
  }
  const missing = repositoryTypes.filter((type) => !byType.has(type));
  if (missing.length > 0) refuse(`${allReposKey} lacks the types ${missing.join(', ')}`);
  const thisType = parsed[thisRepoTypeKey];
  if (!isRepositoryType(thisType)) {
    return refuse(
      `${thisRepoTypeKey} is ${describeValue(thisType)}; expected a type listed in ${allReposKey}: ${[...byType.keys()].join(', ')}`,
    );
  }
  if (rulesVersionKey in parsed && legacyRulesVersionKey in parsed) {
    return refuse(
      `holds both ${rulesVersionKey} and ${legacyRulesVersionKey}, the key older puni wrote; keep only ${rulesVersionKey}`,
    );
  }
  const key = legacyRulesVersionKey in parsed ? legacyRulesVersionKey : rulesVersionKey;
  const rulesVersion = parsed[key];
  if (typeof rulesVersion !== 'number' || !Number.isSafeInteger(rulesVersion) || rulesVersion < 1) {
    const keep =
      rulesVersion === undefined
        ? ` ("${rulesVersionKey}": 1 keeps the verdict the repository had)`
        : '';
    return refuse(
      `${key} is ${describeValue(rulesVersion)}; expected a positive integer of at most ${String(Number.MAX_SAFE_INTEGER)}${keep}`,
    );
  }
  const listed = (type: PuniRepositoryType): PuniRepositoryEntry =>
    byType.get(type) ?? refuse(`${allReposKey} lacks the types ${type}`);
  return {
    document: parsed,
    registry: {
      thisType,
      rulesVersion,
      rulesVersionKey: key,
      repos: {
        'system-state': listed('system-state'),
        'system-records': listed('system-records'),
      },
      partitionReadWhen: readPartitionReadWhen(parsed[partitionReadWhenKey], refuse),
    },
  };
}

export function formatRegistry(
  thisType: PuniRepositoryType,
  remotes: Readonly<Record<PuniRepositoryType, string>>,
  rulesVersion: number,
  partitionReadWhen: ReadonlyMap<string, string> = new Map(),
): string {
  return JSON.stringify({
    [thisRepoTypeKey]: thisType,
    [rulesVersionKey]: rulesVersion,
    [allReposKey]: repositoryTypes.map((type) => ({
      type,
      remote: { type: 'github', url: remotes[type] },
    })),
    ...(partitionReadWhen.size === 0
      ? {}
      : { [partitionReadWhenKey]: Object.fromEntries(partitionReadWhen) }),
  });
}

/** Pins `rulesVersion` under `rules-version`, which takes the place of the older `rules` key. */
export function repinRegistry(text: string, file: string, rulesVersion: number): string {
  const { document } = readRegistryDocument(text, file);
  return formatJson(
    Object.fromEntries(
      Object.entries(document).map(([key, value]): [string, unknown] =>
        key === rulesVersionKey || key === legacyRulesVersionKey
          ? [rulesVersionKey, rulesVersion]
          : [key, value],
      ),
    ),
  );
}

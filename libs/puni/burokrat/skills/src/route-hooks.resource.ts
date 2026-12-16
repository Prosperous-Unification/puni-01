import { dirname, isAbsolute, join } from 'node:path';
import {
  parseJson,
  type PuniRecordsCheckout,
  type PuniRepositoryPairsResource,
  type PuniStateLookup,
  realPathOf,
  repositoryNameOf,
} from '@puni-monorepo/shared-checkout';
import { isSyntaxError } from '@puni-monorepo/shared-failures';
import type {
  PuniAmbientEnvironment,
  PuniFileSystem,
  PuniTomlParser,
} from '@puni-monorepo/shared-ports';
import type { PuniRouteHooksResource, PuniSkillsDefect, PuniRouteDirectives } from './contract';
import {
  codexRouteTrustHash,
  codexRouteTrustKey,
  codexTrustHashOf,
  holdsRouteHook,
  missingStateDirective,
  routeCommand,
  routeDirective,
  withRouteHook,
} from './prompt-route';
import { routerPaths } from './skill-files.resource';

export interface PuniRouteHooksRequirements {
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly tomlParser: PuniTomlParser;
}

const claudeSettings = '.claude/settings.json';

interface PlannedWrite {
  readonly path: string;
  readonly shown: string;
  readonly text: string;
  readonly existed: boolean;
  /** An append keeps a file's mode, and a private replacement is the user's alone: config.toml can hold credentials. */
  readonly how: 'replace' | 'replace-private' | 'append';
}

function tomlKey(key: string): string {
  return `"${key.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function isTable(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(value: unknown, name: string): unknown {
  return isTable(value) ? value[name] : undefined;
}

function trustOf(config: unknown, key: string): Readonly<Record<string, unknown>> | undefined {
  const entry = field(field(field(config, 'hooks'), 'state'), key);
  return isTable(entry) ? entry : undefined;
}

/** Beside config.toml only while it is replaced, so an interrupted upgrade loses nothing. */
const keptSuffix = '.before-puni-upgrade';

/** The config with only the hash trusted at `key` changed, in whatever TOML form it is written. */
function withTrustedHash(
  config: string,
  parseToml: (text: string) => unknown,
  { key, from, to }: { readonly key: string; readonly from: string; readonly to: string },
): string | undefined {
  const parsed = parseToml(config);
  const hooks = field(parsed, 'hooks');
  const state = field(hooks, 'state');
  const trust = field(state, key);
  if (!isTable(parsed) || !isTable(hooks) || !isTable(state) || !isTable(trust)) return undefined;
  const upgraded = {
    ...parsed,
    hooks: { ...hooks, state: { ...state, [key]: { ...trust, trusted_hash: to } } },
  };
  // A replacement keeps the order of keys, so equal documents have equal JSON.
  const wanted = JSON.stringify(upgraded);
  for (let at = config.indexOf(from); at !== -1; at = config.indexOf(from, at + 1)) {
    const candidate = `${config.slice(0, at)}${to}${config.slice(at + from.length)}`;
    if (JSON.stringify(parseToml(candidate)) === wanted) return candidate;
  }
  return undefined;
}

function jsonWrite(path: string, shown: string, document: unknown, existed: boolean): PlannedWrite {
  return { path, shown, text: `${JSON.stringify(document, null, 2)}\n`, existed, how: 'replace' };
}

export function createRouteHooks({
  fileSystem,
  ambientEnvironment,
  tomlParser,
}: PuniRouteHooksRequirements): PuniRouteHooksResource {
  const parseToml = (text: string): unknown => tomlParser.parse(text);
  function readJson(
    path: string,
    shown: string,
  ): { readonly value: unknown } | PuniSkillsDefect | 'absent' {
    if (fileSystem.stat(path, 'follow') === 'absent') return 'absent';
    const text = fileSystem.readText(path);
    // A confined Codex round leaves an empty hooks.json in the Codex home.
    if (text.trim() === '') return 'absent';
    try {
      return { value: JSON.parse(text) };
    } catch (caught) {
      if (!isSyntaxError(caught)) throw caught;
      return { kind: 'defective', reason: `${shown} is not valid JSON; correct it and rerun` };
    }
  }

  function planClaude(root: string, shown: string): readonly PlannedWrite[] | PuniSkillsDefect {
    const path = join(root, claudeSettings);
    const read = readJson(path, shown);
    if (typeof read !== 'string' && 'kind' in read) return read;
    const routed = withRouteHook(read === 'absent' ? {} : read.value);
    if ('invalid' in routed) {
      return {
        kind: 'defective',
        reason: `${shown}: ${routed.invalid}; correct it and rerun`,
      };
    }
    if (!routed.changed && routed.document['disableBundledSkills'] === true) return [];
    // Bundled skills such as /code-review and /loop compete with the puni skill for the same prompts.
    const document = { ...routed.document, disableBundledSkills: true };
    return [jsonWrite(path, shown, document, read !== 'absent')];
  }

  /** The records layout has no place for `.claude`, so the hook stays out of Git's sight there. */
  function planRecords(records: PuniRecordsCheckout): readonly PlannedWrite[] | PuniSkillsDefect {
    const settings = planClaude(records.root, join(records.root, claudeSettings));
    if ('kind' in settings) return settings;
    const path = join(records.gitDirectory, 'info/exclude');
    const existed = fileSystem.stat(path, 'follow') !== 'absent';
    const listed = existed ? fileSystem.readText(path) : '';
    const pattern = `/${claudeSettings}`;
    if (listed.split('\n').includes(pattern)) return settings;
    const separator = listed === '' || listed.endsWith('\n') ? '' : '\n';
    const text = `${separator}${pattern}\n`;
    return [{ path, shown: path, text, existed, how: 'append' }, ...settings];
  }

  // Codex canonicalizes a set CODEX_HOME and keys trust by that path; its default stays as is.
  function codexHome(): string | PuniSkillsDefect {
    const named = ambientEnvironment.variables()['CODEX_HOME'];
    if (named === undefined || named === '') return join(fileSystem.homeDirectory(), '.codex');
    if (!isAbsolute(named)) {
      return {
        kind: 'defective',
        reason: `CODEX_HOME ${named} is not an absolute path; set it to one`,
      };
    }
    return (
      realPathOf(fileSystem, named) ?? {
        kind: 'defective',
        reason: `CODEX_HOME ${named} loops through links; fix the links`,
      }
    );
  }

  function planCodex(): readonly PlannedWrite[] | PuniSkillsDefect {
    const home = codexHome();
    if (typeof home !== 'string') return home;
    const hooksFile = join(home, 'hooks.json');
    const read = readJson(hooksFile, hooksFile);
    if (typeof read !== 'string' && 'kind' in read) return read;
    const routed = withRouteHook(read === 'absent' ? {} : read.value, 'by-position');
    if ('invalid' in routed) {
      return { kind: 'defective', reason: `${hooksFile}: ${routed.invalid}; correct it and rerun` };
    }
    const planned = routed.changed
      ? [jsonWrite(hooksFile, hooksFile, routed.document, read !== 'absent')]
      : [];

    const configFile = join(home, 'config.toml');
    const kept = `${realPathOf(fileSystem, configFile) ?? configFile}${keptSuffix}`;
    if (fileSystem.stat(kept, 'no-follow') !== 'absent') {
      return {
        kind: 'defective',
        reason: `an interrupted upgrade left ${kept}; move it to ${configFile} if that is missing, delete it otherwise, then rerun`,
      };
    }
    const configExists = fileSystem.stat(configFile, 'follow') !== 'absent';
    const config = configExists ? fileSystem.readText(configFile) : '';
    const key = codexRouteTrustKey(hooksFile, routed.group, routed.handler);
    const parsed = parseToml(config);
    if (parsed === undefined) {
      return { kind: 'defective', reason: `${configFile} is not valid TOML; correct it and rerun` };
    }
    const trust = trustOf(parsed, key);
    if (trust === undefined) {
      const separator = config === '' || config.endsWith('\n') ? '' : '\n';
      const table = `${separator}\n[hooks.state.${tomlKey(key)}]\ntrusted_hash = "${codexRouteTrustHash}"\nenabled = true\n`;
      // Codex stops loading a config.toml it cannot parse, as when hooks.state is an inline table.
      if (parseToml(config + table) === undefined) {
        return {
          kind: 'defective',
          reason: `${configFile} cannot take a [hooks.state] table for ${key} as written; move its hooks.state entries into [hooks.state."KEY"] tables and rerun`,
        };
      }
      const append: PlannedWrite = {
        path: configFile,
        shown: configFile,
        text: table,
        existed: configExists,
        how: 'append',
      };
      return [...planned, append];
    }
    if (trust['enabled'] === false) {
      return {
        kind: 'defective',
        reason: `${configFile} disables the ${routeCommand} hook at ${key}; set enabled = true there or delete the entry, then rerun`,
      };
    }
    if (trust['trusted_hash'] === codexRouteTrustHash) return planned;
    // Trust in exactly the earlier route hook that stands there carries over to its replacement.
    const earlier = routed.replaced === undefined ? undefined : codexTrustHashOf(routed.replaced);
    const upgraded =
      earlier !== undefined && trust['trusted_hash'] === earlier
        ? withTrustedHash(config, parseToml, { key, from: earlier, to: codexRouteTrustHash })
        : undefined;
    if (upgraded === undefined) {
      return {
        kind: 'defective',
        reason: `${configFile} trusts another version of the ${routeCommand} hook at ${key}; delete that entry and rerun puni burokrat skills install`,
      };
    }
    const trusted: PlannedWrite = {
      path: configFile,
      shown: configFile,
      text: upgraded,
      existed: true,
      how: 'replace-private',
    };
    // Trust first: a rerun after an interruption then finds the current hash and replaces the hook.
    return [trusted, ...planned];
  }

  /** `write` would open a private file to other users, and no port changes a file in place. */
  function replacePrivately(path: string, text: string): void {
    const kept = `${path}${keptSuffix}`;
    fileSystem.writeNew(kept, fileSystem.readText(path));
    fileSystem.remove(path);
    fileSystem.writeNew(path, text);
    fileSystem.remove(kept);
  }

  return {
    plan({ state, records }, platform) {
      const plans = [
        ...(platform === undefined || platform === 'claude'
          ? [planClaude(state, claudeSettings), ...(records ? [planRecords(records)] : [])]
          : []),
        ...(platform === undefined || platform === 'codex' ? [planCodex()] : []),
      ];
      const writes: PlannedWrite[] = [];
      for (const plan of plans) {
        if ('kind' in plan) return plan;
        for (const write of plan) {
          const target = realPathOf(fileSystem, write.path);
          if (target === undefined) {
            return {
              kind: 'defective',
              reason: `${write.shown} loops through links; fix the links`,
            };
          }
          writes.push({ ...write, path: target });
        }
      }
      return {
        apply() {
          for (const write of writes) {
            fileSystem.makeDirectory(dirname(write.path));
            if (write.how === 'append') fileSystem.append(write.path, write.text);
            else if (write.how === 'replace-private') replacePrivately(write.path, write.text);
            else fileSystem.write(write.path, write.text);
          }
          return {
            created: writes.filter((write) => !write.existed).map((write) => write.shown),
            updated: writes.filter((write) => write.existed).map((write) => write.shown),
          };
        },
      };
    },
  };
}

/**
 * Silent in a checkout that is neither half of a registered pair: the hook runs there too. Only a
 * records checkout PUNI already knew is told that its state checkout is missing.
 */
export function createRouteDirectives({
  repositoryPairs,
  fileSystem,
  ambientEnvironment,
}: Omit<PuniRouteHooksRequirements, 'tomlParser'> & {
  readonly repositoryPairs: PuniRepositoryPairsResource;
}): PuniRouteDirectives {
  /** Only the installer puts the route hook in a project, so one there marks a records checkout it knew. */
  function carriesRouteHook(root: string): boolean {
    const path = join(root, claudeSettings);
    if (fileSystem.stat(path, 'follow') !== 'file') return false;
    const settings = parseJson(fileSystem.readText(path));
    return 'value' in settings && holdsRouteHook(settings.value);
  }

  function explainMissingState({
    root,
    registry,
    problems,
  }: Extract<PuniStateLookup, { kind: 'unregistered' }>): string | undefined {
    if (registry === undefined && !carriesRouteHook(root)) return undefined;
    const state = registry?.repos['system-state'];
    const clone = state && {
      url: state.remote.url,
      path: join(dirname(root), repositoryNameOf(state)),
    };
    return missingStateDirective({ records: root, clone, problems });
  }

  return (cwd) => {
    // Claude Code runs the hook wherever the agent last cd'd; the session's own project is fixed.
    const project = ambientEnvironment.variables()['CLAUDE_PROJECT_DIR'];
    const found = repositoryPairs.locateState(
      project === undefined || project === '' ? cwd : project,
    );
    // A user-level Codex hook runs in every session, PUNI's or not.
    if (found.kind === 'outside-git') return { kind: 'routed', directive: undefined };
    if (found.kind === 'unregistered') {
      return { kind: 'routed', directive: explainMissingState(found) };
    }
    const state = found.state.root;
    const installed = routerPaths(undefined)
      .map((file) => join(state, file))
      .filter((path) => fileSystem.stat(path, 'follow') === 'file');
    const records = found.enteredRecords?.root;
    return { kind: 'routed', directive: routeDirective(installed, { state, records }) };
  };
}

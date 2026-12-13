import { dirname, isAbsolute, join } from 'node:path';
import { PuniRegistryMissing } from '@puni-monorepo/shared-checkout';
import { isSyntaxError } from '@puni-monorepo/shared-failures';
import type {
  PuniAmbientEnvironment,
  PuniFileSystem,
  PuniTomlParser,
} from '@puni-monorepo/shared-ports';
import type {
  PuniRouteHooksResource,
  PuniSkillsDefect,
  PuniSkillsRequirements,
  PuniRouteDirectives,
} from './contract';
import {
  codexRouteTrustHash,
  codexRouteTrustKey,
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
  /** An append keeps a file's mode and links: config.toml can hold credentials. */
  readonly how: 'replace' | 'append';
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

  function planClaude(root: string): readonly PlannedWrite[] | PuniSkillsDefect {
    const path = join(root, claudeSettings);
    const read = readJson(path, claudeSettings);
    if (typeof read !== 'string' && 'kind' in read) return read;
    const routed = withRouteHook(read === 'absent' ? {} : read.value);
    if ('invalid' in routed) {
      return {
        kind: 'defective',
        reason: `${claudeSettings}: ${routed.invalid}; correct it and rerun`,
      };
    }
    if (!routed.changed && routed.document['disableBundledSkills'] === true) return [];
    // Bundled skills such as /code-review and /loop compete with the puni skill for the same prompts.
    const document = { ...routed.document, disableBundledSkills: true };
    return [jsonWrite(path, claudeSettings, document, read !== 'absent')];
  }

  /** The path with every link resolved, as realpath gives it; a missing tail is kept as named. */
  function realPath(named: string): string | undefined {
    const pending = named.split('/').filter((segment) => segment !== '');
    let path = '/';
    for (let hops = 0; pending.length > 0;) {
      const next = join(path, pending.shift() ?? '');
      if (fileSystem.stat(next, 'no-follow') !== 'symlink') {
        path = next;
        continue;
      }
      if (++hops > 40) return undefined;
      const target = fileSystem.readLink(next);
      pending.unshift(...target.split('/').filter((segment) => segment !== ''));
      if (isAbsolute(target)) path = '/';
    }
    return path;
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
      realPath(named) ?? {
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
    if (trust['trusted_hash'] !== codexRouteTrustHash) {
      return {
        kind: 'defective',
        reason: `${configFile} trusts another version of the ${routeCommand} hook at ${key}; delete that entry and rerun puni burokrat skills install`,
      };
    }
    if (trust['enabled'] === false) {
      return {
        kind: 'defective',
        reason: `${configFile} disables the ${routeCommand} hook at ${key}; set enabled = true there or delete the entry, then rerun`,
      };
    }
    return planned;
  }

  return {
    plan(root, platform) {
      const plans = [
        ...(platform === undefined || platform === 'claude' ? [planClaude(root)] : []),
        ...(platform === undefined || platform === 'codex' ? [planCodex()] : []),
      ];
      const writes: PlannedWrite[] = [];
      for (const plan of plans) {
        if ('kind' in plan) return plan;
        for (const write of plan) {
          const target = realPath(write.path);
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

export function createRouteDirectives({
  checkoutRegistry,
  fileSystem,
  ambientEnvironment,
}: Pick<PuniSkillsRequirements, 'checkoutRegistry'> &
  Omit<PuniRouteHooksRequirements, 'tomlParser'>): PuniRouteDirectives {
  return (cwd) => {
    // Claude Code runs the hook wherever the agent last cd'd; the session's own project is fixed.
    const project = ambientEnvironment.variables()['CLAUDE_PROJECT_DIR'];
    let root: string;
    let type: string;
    try {
      ({ root, type } = checkoutRegistry.locate(
        project === undefined || project === '' ? cwd : project,
      ));
    } catch (caught) {
      // A user-level Codex hook runs in every session, PUNI's or not.
      if (caught instanceof PuniRegistryMissing) return { kind: 'routed', directive: undefined };
      throw caught;
    }
    const installed = routerPaths(undefined)
      .map((file) => join(root, file))
      .filter((path) => fileSystem.stat(path, 'follow') === 'file');
    // Only the system-state repository can install the skill; elsewhere its absence is expected.
    if (installed.length === 0 && type !== 'system-state')
      return { kind: 'routed', directive: undefined };
    return { kind: 'routed', directive: routeDirective(installed) };
  };
}

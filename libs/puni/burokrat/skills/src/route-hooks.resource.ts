import { dirname, join } from 'node:path';
import { PuniRegistryMissing } from '@puni-monorepo/shared-checkout';
import { isSyntaxError } from '@puni-monorepo/shared-failures';
import type { PuniAmbientEnvironment, PuniFileSystem } from '@puni-monorepo/shared-ports';
import type {
  PuniRouteHooksResource,
  PuniSkillsDefect,
  PuniSkillsRequirements,
  PuniSkillsRouter,
} from './contract';
import {
  codexRouteTrustHash,
  codexRouteTrustKey,
  routeCommand,
  routeDirective,
  withRouteHook,
} from './prompt-route';

export interface PuniRouteHooksRequirements {
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
}

const claudeSettings = '.claude/settings.json';

const routerFiles = ['.claude/skills/puni/SKILL.md', '.agents/skills/puni/SKILL.md'];

interface PlannedWrite {
  readonly path: string;
  readonly shown: string;
  readonly text: string;
  readonly existed: boolean;
}

function tomlKey(key: string): string {
  return `"${key.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function jsonWrite(path: string, shown: string, document: unknown, existed: boolean): PlannedWrite {
  return { path, shown, text: `${JSON.stringify(document, null, 2)}\n`, existed };
}

export function createRouteHooks({
  fileSystem,
  ambientEnvironment,
}: PuniRouteHooksRequirements): PuniRouteHooksResource {
  function readJson(
    path: string,
    shown: string,
  ): { readonly value: unknown } | PuniSkillsDefect | 'absent' {
    if (fileSystem.stat(path, 'follow') === 'absent') return 'absent';
    const text = fileSystem.readText(path);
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
    const document = { ...routed.document, disableBundledSkills: true };
    return [jsonWrite(path, claudeSettings, document, read !== 'absent')];
  }

  function planCodex(): readonly PlannedWrite[] | PuniSkillsDefect {
    const named = ambientEnvironment.variables()['CODEX_HOME'];
    const home =
      named === undefined || named === '' ? join(fileSystem.homeDirectory(), '.codex') : named;
    const hooksFile = join(home, 'hooks.json');
    const read = readJson(hooksFile, hooksFile);
    if (typeof read !== 'string' && 'kind' in read) return read;
    const routed = withRouteHook(read === 'absent' ? {} : read.value);
    if ('invalid' in routed) {
      return { kind: 'defective', reason: `${hooksFile}: ${routed.invalid}; correct it and rerun` };
    }
    const planned = routed.changed
      ? [jsonWrite(hooksFile, hooksFile, routed.document, read !== 'absent')]
      : [];

    const configFile = join(home, 'config.toml');
    const configExists = fileSystem.stat(configFile, 'follow') !== 'absent';
    const config = configExists ? fileSystem.readText(configFile) : '';
    const header = `[hooks.state.${tomlKey(codexRouteTrustKey(hooksFile, routed.group))}]`;
    const lines = config.split('\n');
    const at = lines.findIndex((line) => line.trim() === header);
    if (at === -1) {
      const separator = config === '' || config.endsWith('\n') ? '' : '\n';
      const trust = `${header}\ntrusted_hash = "${codexRouteTrustHash}"\nenabled = true\n`;
      return [
        ...planned,
        {
          path: configFile,
          shown: configFile,
          text: `${config}${separator}\n${trust}`,
          existed: configExists,
        },
      ];
    }
    const end = lines.findIndex((line, index) => index > at && line.trimStart().startsWith('['));
    const section = lines.slice(at + 1, end === -1 ? undefined : end).map((line) => line.trim());
    if (!section.includes(`trusted_hash = "${codexRouteTrustHash}"`)) {
      return {
        kind: 'defective',
        reason: `${configFile} ${header} trusts another version of the ${routeCommand} hook; delete that section and rerun puni burokrat skills install`,
      };
    }
    if (section.includes('enabled = false')) {
      return {
        kind: 'defective',
        reason: `${configFile} ${header} disables the ${routeCommand} hook; set enabled = true there or delete the section, then rerun`,
      };
    }
    return planned;
  }

  return {
    install(root, platform) {
      const plans = [
        ...(platform === undefined || platform === 'claude' ? [planClaude(root)] : []),
        ...(platform === undefined || platform === 'codex' ? [planCodex()] : []),
      ];
      const writes: PlannedWrite[] = [];
      for (const plan of plans) {
        if ('kind' in plan) return plan;
        writes.push(...plan);
      }
      for (const write of writes) {
        fileSystem.makeDirectory(dirname(write.path));
        fileSystem.write(write.path, write.text);
      }
      return {
        created: writes.filter((write) => !write.existed).map((write) => write.shown),
        updated: writes.filter((write) => write.existed).map((write) => write.shown),
      };
    },
  };
}

export function createSkillsRouter({
  checkoutRegistry,
  fileSystem,
}: Pick<PuniSkillsRequirements, 'checkoutRegistry'> & {
  readonly fileSystem: PuniFileSystem;
}): PuniSkillsRouter {
  return (cwd) => {
    let root: string;
    try {
      root = checkoutRegistry.locate(cwd).root;
    } catch (caught) {
      // A user-level Codex hook runs in every session, PUNI's or not.
      if (caught instanceof PuniRegistryMissing) return { kind: 'routed', directive: undefined };
      throw caught;
    }
    const installed = routerFiles
      .map((file) => join(root, file))
      .filter((path) => fileSystem.stat(path, 'follow') === 'file');
    return {
      kind: 'routed',
      directive: installed.length === 0 ? undefined : routeDirective(installed),
    };
  };
}

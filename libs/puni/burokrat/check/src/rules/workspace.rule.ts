import {
  type PuniCheckoutFiles,
  isRecord,
  repositoryNameOf,
  parseJson,
  readMarkdown,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';
import { listInlineCode } from '../docs';
import { readAsBefore } from '../links';

function judgeRecordsLocation(
  { files, registry }: PuniRuleReading,
  listSpans: (text: string) => readonly string[],
): PuniRuleBreach[] {
  {
    const path = 'AGENTS.md';
    if (!files.exists(path)) return [];
    const text = files.readText(path);
    const records = registry.repos['system-records'];
    const { url } = records.remote;
    const sibling = `../${repositoryNameOf(records)}`;
    const remedy = `write the records repository as ${url}, checked out as \`${sibling}\``;
    const breaches: PuniRuleBreach[] = [];
    if (!text.includes(url)) {
      breaches.push({ path, message: `does not give the records repository URL ${url}`, remedy });
    }
    const siblings = listSpans(text).filter((span) => /^\.\.\/[^/\s]+$/u.test(span));
    if (siblings.length === 0) {
      breaches.push({ path, message: `does not give the records checkout ${sibling}`, remedy });
    }
    for (const given of siblings.filter((span) => span !== sibling)) {
      breaches.push({
        path,
        message: `gives the records checkout ${given}, not ${sibling}`,
        remedy,
      });
    }
    return breaches;
  }
}

const recordsRemedy =
  'give the records repository in AGENTS.md as puni.json registers it: its system-records URL, and `../<name>` for its checkout';

export const matchRecordsLocation: PuniRepositoryRule = {
  id: 'agents.records',
  since: 1,
  until: 3,
  remedy: recordsRemedy,
  judge: (reading) => judgeRecordsLocation(reading, listInlineCode),
};

export const matchReadRecordsLocation: PuniRepositoryRule = {
  id: 'agents.records',
  since: 3,
  remedy: recordsRemedy,
  judge: (reading) =>
    judgeRecordsLocation(reading, (text) =>
      readMarkdown(text, readAsBefore).spans.map(({ code }) => code),
    ),
};

const workflow = '.github/workflows/ci.yml';

const gateScripts = ['gate', 'gate:affected'] as const;

function runsScript(text: string, script: string): boolean {
  return new RegExp(`\\bbun run ${script}(?![\\w:-])`, 'u').test(text);
}

/** Parts of `bun run <part>` steps joined by `&&`, which CI may run as separate jobs. */
function readGateParts(files: PuniCheckoutFiles, script: string): readonly string[] {
  if (!files.exists('package.json')) return [];
  const read = parseJson(files.readText('package.json'));
  if ('problem' in read) return [];
  const scripts = isRecord(read.value) ? read.value['scripts'] : undefined;
  const body = isRecord(scripts) ? scripts[script] : undefined;
  if (typeof body !== 'string') return [];
  const parts = body.split('&&').map((step) => /^\s*bun run ([\w:-]+)\s*$/u.exec(step)?.[1]);
  return parts.every((part): part is string => part !== undefined) ? parts : [];
}

/** A system-state repository without `nx.json` holds no code, so the workspace rules skip it. */
function isWorkspace(files: PuniCheckoutFiles): boolean {
  return files.exists('nx.json');
}

export const requireCiGate: PuniRepositoryRule = {
  id: 'ci.gate',
  since: 1,
  remedy: `run \`bun run gate\` on pushes and \`bun run gate:affected\` on pull requests in ${workflow}, each whole or every \`bun run\` part of it`,
  judge({ files }) {
    if (!isWorkspace(files)) return [];
    if (!files.exists(workflow)) return [{ path: workflow, message: 'is missing' }];
    const text = files.readText(workflow);
    return gateScripts.flatMap((script) => {
      if (runsScript(text, script)) return [];
      const parts = readGateParts(files, script);
      const missing = parts.filter((part) => !runsScript(text, part));
      if (parts.length > 0 && missing.length === 0) return [];
      const message =
        missing.length < parts.length
          ? `does not run bun run ${script}, nor its parts ${missing.map((part) => `bun run ${part}`).join(', ')}`
          : `does not run bun run ${script}`;
      return [{ path: workflow, message }];
    });
  },
};

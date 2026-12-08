import { describe, expect, test } from 'bun:test';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import { createJsonFiles } from './json-files.resource';

describe('[p30] the JSON files of a call', () => {
  test('appends a line of JSON each time, to a file it starts when there is none', () => {
    const host = createMemoryHost({ '/w/run.sqlite': '' });
    const jsonFiles = createJsonFiles({ fileSystem: host.services.fileSystem() });

    jsonFiles.appendLine('/w/run.sqlite.progress.jsonl', {
      task: 'brew',
      kind: 'tool',
      text: 'Write',
    });
    jsonFiles.appendLine('/w/run.sqlite.progress.jsonl', {
      task: 'brew',
      kind: 'text',
      text: 'Sencha',
    });

    expect(host.services.fileSystem().readText('/w/run.sqlite.progress.jsonl')).toBe(
      '{"task":"brew","kind":"tool","text":"Write"}\n{"task":"brew","kind":"text","text":"Sencha"}\n',
    );
  });
});

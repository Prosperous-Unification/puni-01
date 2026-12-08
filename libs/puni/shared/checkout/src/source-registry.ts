import { posix } from 'node:path';
import { compareBytes } from './byte-order';
import type {
  PuniInstalledGlobals,
  PuniSourceReader,
  PuniSourceReading,
  PuniSourceRegistry,
} from './contract';
import { PuniSourceReadersOverlap } from './failures';

type Remembered<Value> = { readonly value: Value } | { readonly failure: unknown };

function recall<Value>(
  known: Map<string, Remembered<Value>>,
  key: string,
  ask: () => Value,
): Value {
  let answer = known.get(key);
  if (answer === undefined) {
    try {
      answer = { value: ask() };
    } catch (caught) {
      answer = { failure: caught };
    }
    known.set(key, answer);
  }
  if ('failure' in answer) throw answer.failure;
  return answer.value;
}

function remember(reader: PuniSourceReader): PuniSourceReader {
  const readings = new Map<string, Remembered<PuniSourceReading>>();
  const globals = new Map<string, Remembered<PuniInstalledGlobals>>();
  return {
    extensions: reader.extensions,
    since: reader.since,
    read: (text) => recall(readings, text, () => reader.read(text)),
    globals: (root) => recall(globals, root, () => reader.globals(root)),
  };
}

/** Each text and each root's globals are read once, a failure thrown again on every ask. */
export function openSourceRegistry(readers: readonly PuniSourceReader[]): PuniSourceRegistry {
  const byExtension = new Map<string, PuniSourceReader>();
  for (const reader of readers) {
    const remembered = remember(reader);
    for (const extension of reader.extensions.map((written) => written.toLowerCase())) {
      if (byExtension.has(extension))
        throw new PuniSourceReadersOverlap({ details: { extension } });
      byExtension.set(extension, remembered);
    }
  }
  return {
    extensions: (rulesVersion) =>
      [...byExtension]
        .filter(([, reader]) => reader.since <= rulesVersion)
        .map(([extension]) => extension)
        .sort(compareBytes),
    readerOf(path, rulesVersion) {
      const reader = byExtension.get(posix.extname(path).toLowerCase());
      return reader !== undefined && reader.since <= rulesVersion ? reader : undefined;
    },
  };
}

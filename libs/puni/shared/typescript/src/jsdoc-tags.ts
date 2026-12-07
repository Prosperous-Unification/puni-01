function findTags(text: string, names: readonly string[]): string[] {
  const opener = new RegExp(`^\\s*@(?:${names.join('|')})(?![\\w$])`, 'gmu');
  return [...text.matchAll(opener)].map((match) => text.slice(match.index + match[0].length));
}

function skipType(text: string): string {
  const rest = text.trimStart();
  if (!rest.startsWith('{')) return rest;
  let depth = 0;
  for (let at = 0; at < rest.length; at += 1) {
    if (rest[at] === '{') depth += 1;
    if (rest[at] === '}') depth -= 1;
    if (depth === 0) return rest.slice(at + 1).trimStart();
  }
  return '';
}

const identifier = /^[A-Za-z_$][\w$]*/u;

export function listTypedefs(text: string): string[] {
  return findTags(text, ['typedef', 'callback']).flatMap(
    (rest) => identifier.exec(skipType(rest))?.[0] ?? [],
  );
}

export function listTemplateNames(text: string): string[] {
  const names: string[] = [];
  for (const tag of findTags(text, ['template'])) {
    let rest = skipType(tag).split('\n')[0] ?? '';
    for (;;) {
      const name = /^\s*\[?([A-Za-z_$][\w$]*)[^,\s]*\s*(,?)/u.exec(rest);
      if (name === null) break;
      names.push(name[1] ?? '');
      if (name[2] === '') break;
      rest = rest.slice(name[0].length);
    }
  }
  return names;
}

export function listImportNames(text: string): string[] {
  return findTags(text, ['import']).flatMap((tag) => {
    const clause = /^([\s\S]*?)\bfrom\s*["']/u.exec(tag)?.[1];
    if (clause === undefined) return [];
    return clause
      .replace(/[{}]/gu, ',')
      .split(',')
      .flatMap((part) => identifier.exec(part.trim().split(/\s+/u).at(-1) ?? '')?.[0] ?? []);
  });
}

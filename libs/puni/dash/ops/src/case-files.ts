import type { PuniCaseFile } from './verify-cases';

/** The common file's cases, roles, lists and scenarios, then the type's. */
export function joinCaseFiles(common: PuniCaseFile, own: PuniCaseFile): PuniCaseFile {
  const keys = (file: PuniCaseFile) => file.inventory.authorizedKeys;
  return {
    cases: [...common.cases, ...own.cases],
    roles: Object.fromEntries(
      [...new Set([...Object.keys(common.roles), ...Object.keys(own.roles)])].map((role) => [
        role,
        [...(common.roles[role] ?? []), ...(own.roles[role] ?? [])],
      ]),
    ),
    inventory: {
      listening: [...common.inventory.listening, ...own.inventory.listening],
      services: [...common.inventory.services, ...own.inventory.services],
      users: [...common.inventory.users, ...own.inventory.users],
      authorizedKeys: Object.fromEntries(
        [...new Set([...Object.keys(keys(common)), ...Object.keys(keys(own))])].map((user) => [
          user,
          [...(keys(common)[user] ?? []), ...(keys(own)[user] ?? [])],
        ]),
      ),
      nftTables: [...common.inventory.nftTables, ...own.inventory.nftTables],
      packages: [...common.inventory.packages, ...own.inventory.packages],
    },
    scenarios: [...common.scenarios, ...own.scenarios],
    ...(own.prepare === undefined ? {} : { prepare: own.prepare }),
  };
}

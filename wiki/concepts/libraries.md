---
puni-doc-type: wiki-page
title: Libraries
read-when: deciding which library new code belongs in, or what one library may import of another
---

# Libraries

Every project's `scope:<name>` tag is its lint boundary. Five shapes:

- **app**: `apps/puni/cli`. It only wires: parses the command line, composes the graph and
  dispatches to commands.
- **shared**: `libs/puni/shared/*`: what more than one group needs, and the host services every
  group reaches the machine through.
- **plugin**: `libs/puni/shared/nx` and `libs/puni/shared/typescript`: the tech-specific side of a
  shared interface.
- **group**: one library per command group at `libs/puni/<role>/<group>` (`scope:<role>`,
  `type:group`); every planned group has its library, holding only `group.ts` and `index.ts`
  until it has commands.
- **workflow**: `libs/puni/workflow/<group>`: what runs across the roles; it reaches the groups'
  work only through the `puni.*` SDK the app gives it.

What may import what is `moduleBoundaries` in [eslint.config.js](../../eslint.config.js). How a
library documents itself is [documentation](documentation.md).

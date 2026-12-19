/**
 * What a bun shim fixes in it: the absolute path of the real bun it runs in its place, and the
 * absolute path of the puni CLI's entry point, whose `dash ops services run` gives a direct
 * `bun test` under the marker `servicesRunVariables.target` its own nested lease.
 */
export interface PuniBunShimSource {
  readonly realBun: string;
  readonly cliEntrypoint: string;
}

/**
 * Writes the bun shim, an entry point named `bun`, into the owner-only {@link bunShimDirectoryIn}
 * of the host's puni state directory, outside every worktree; rewrites it when what it fixes has
 * changed, and returns its directory, which goes first on the PATH of the commands it serves.
 */
export interface PuniBunShims {
  writeBunShim(source: PuniBunShimSource): string;
}

/** The directory of the bun shim under the host's puni state directory. */
export const bunShimDirectoryIn = (stateDirectory: string): string =>
  `${stateDirectory.replace(/\/+$/u, '')}/shims`;

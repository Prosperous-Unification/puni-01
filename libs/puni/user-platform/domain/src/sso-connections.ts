/** Where an organization's guided SSO rollout stands; without a row it is `off`. */
export type PuniRolloutState = 'off' | 'available' | 'enforced';

/** A subject of one provider names nobody at another, so such a change unlinks every identity. */
export function isIdentityChange<Identity extends object>(
  stored: Identity,
  updated: { readonly [Field in keyof Identity]?: Identity[Field] | undefined },
): boolean {
  const storedValues = new Map<string, unknown>(Object.entries(stored));
  return Object.entries(updated).some(
    ([field, value]) => value !== undefined && value !== storedValues.get(field),
  );
}

export function isLastEnforcingConnection({
  state,
  connections,
}: {
  readonly state: PuniRolloutState;
  readonly connections: number;
}): boolean {
  return state === 'enforced' && connections <= 1;
}

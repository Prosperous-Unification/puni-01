/** Claims auth's access tokens give their own meaning, which a resource's configuration may not set. */
const reservedClaims = new Set([
  'iss',
  'sub',
  'sub_profile',
  'aud',
  'exp',
  'nbf',
  'iat',
  'jti',
  'scope',
  'client_id',
  'org_id',
  'act',
  'cnf',
]);

export function isReservedClaim(name: string): boolean {
  return reservedClaims.has(name) || name.startsWith('puni_');
}

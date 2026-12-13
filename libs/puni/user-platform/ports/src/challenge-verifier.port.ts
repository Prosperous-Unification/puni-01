export type PuniChallengeVerdict =
  { readonly outcome: 'passed' } | { readonly outcome: 'refused'; readonly reason: string };

export interface PuniChallengeVerifier {
  verify(token: string, clientIp: string): Promise<PuniChallengeVerdict>;
}

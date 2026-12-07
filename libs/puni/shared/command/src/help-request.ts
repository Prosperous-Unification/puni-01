export interface PuniHelpRequest {
  readonly kind: 'help';
  readonly path: readonly string[];
}

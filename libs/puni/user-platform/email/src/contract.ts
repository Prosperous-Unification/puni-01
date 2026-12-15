/** How mail leaves: as files of a directory, or to an SMTP server. */
export type PuniEmailSettings =
  | { readonly transport: 'outbox'; readonly directory: string }
  | { readonly transport: 'smtp'; readonly url: string; readonly from: string };

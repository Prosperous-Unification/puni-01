/**
 * A value read or judged, or the problem that kept it from being one: a configuration that cannot
 * be used, or a reply a rule refuses, for its agent to repair. Each side names the other's field as
 * absent, so a check of either field tells them apart.
 */
export type PuniValueOrProblem<Value> =
  | { readonly value: Value; readonly problem?: undefined }
  | { readonly problem: string; readonly value?: undefined };

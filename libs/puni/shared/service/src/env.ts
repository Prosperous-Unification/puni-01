/**
 * Where a secret is kept, never its value: `provider` names the secret store's provider that
 * resolves it (`env` for an environment variable, whose `path` is the variable's name), `path` the
 * secret within it, `field` one field of a secret that holds several, and `version` a version when
 * the provider keeps them.
 */
export interface SecretRef {
  readonly provider: string;
  readonly path: string;
  readonly field?: string | undefined;
  readonly version?: number | undefined;
}

/** Who asked for a call: a person at a terminal, an agent, or a worker running a task. */
export interface Actor {
  readonly kind: 'person' | 'agent' | 'worker';
  readonly id: string;
}

/** The workflow task a call runs for, and which attempt at it this is, counted from 1. */
export interface RunContext {
  readonly workflow: string;
  readonly task: string;
  readonly attempt: number;
}

/**
 * What one service call runs in, as plain JSON so a call can be written down and run elsewhere:
 * the host it runs on (`id`, `platform` as Node names it, and free-form `labels`), the root of
 * the workspace it works in, who asked, the secrets it may use by name, and the workflow task it
 * runs for, when it runs for one. Live capabilities are never in it: they come from the host's
 * container. Secrets are references a secret store resolves when they are used, so no value is
 * ever written down with an env.
 */
export interface Env {
  readonly host: {
    readonly id: string;
    readonly platform: string;
    readonly labels: Readonly<Record<string, string>>;
  };
  readonly workspace: { readonly root: string };
  readonly actor: Actor;
  readonly secrets: Readonly<Record<string, SecretRef>>;
  readonly run?: RunContext | undefined;
}

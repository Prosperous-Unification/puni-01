/** Asks `ask` every `pollMs` until it answers, or gives undefined once `limitMs` have passed. */
export async function pollUntilAnswered<Answer>(
  ask: () => Promise<Answer | undefined>,
  { limitMs, pollMs }: { readonly limitMs: number; readonly pollMs: number },
): Promise<Answer | undefined> {
  const until = performance.now() + limitMs;
  for (;;) {
    const answer = await ask();
    if (answer !== undefined || performance.now() >= until) return answer;
    await Bun.sleep(Math.min(pollMs, Math.max(0, until - performance.now())));
  }
}

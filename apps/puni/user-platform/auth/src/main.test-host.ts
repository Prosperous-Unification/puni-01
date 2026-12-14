/** What became of the request the test asked the process to make. */
export type PuniTestRequestOutcome = { readonly answered: string } | { readonly refused: string };

async function request(address: string): Promise<PuniTestRequestOutcome> {
  try {
    const response = await fetch(address);
    return { answered: await response.text() };
  } catch (cause) {
    return { refused: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause) };
  }
}

// Loaded into auth's process before its entry file, it asks with whichever fetch is global then.
process.on('message', (address: string) => {
  void request(address).then((outcome) => process.send?.(outcome));
});

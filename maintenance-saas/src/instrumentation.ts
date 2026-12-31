// Privacy rule 6: everything the server prints (the framework included) is scrubbed of names, numbers and text.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { installConsoleScrubber } = await import('./lib/log');
    installConsoleScrubber();
  }
}

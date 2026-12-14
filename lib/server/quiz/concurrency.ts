import 'server-only';

export async function mapWithConcurrency<T, TResult>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, signal: AbortSignal) => Promise<TResult>
): Promise<TResult[]> {
  const results = new Array<TResult>(items.length);
  let nextIndex = 0;
  const stop = new AbortController();
  let failure: unknown;

  async function worker() {
    while (!stop.signal.aborted && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await mapper(items[index], stop.signal);
      } catch (error) {
        if (!stop.signal.aborted) {
          failure = error;
          stop.abort(error);
        }
      }
    }
  }

  // Finish already-started work before returning; a failed request must not
  // keep scheduling AI generation or catalog writes in the background.
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker())
  );
  if (stop.signal.aborted) throw failure;
  return results;
}

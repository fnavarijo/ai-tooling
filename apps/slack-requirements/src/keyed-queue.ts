/**
 * Runs tasks that share a key one at a time, in the order they were enqueued.
 * Tasks with different keys run concurrently. A failed task does not block the next one.
 */
export function createKeyedQueue() {
  const tails = new Map<string, Promise<unknown>>();

  return function run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    tails.set(key, next);
    const cleanup = () => {
      if (tails.get(key) === next) tails.delete(key);
    };
    next.then(cleanup, cleanup);
    return next;
  };
}

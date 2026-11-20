const inFlight = new Map<string,Promise<unknown>>();
/** Coalesce concurrent misses within an instance; the cache generation keeps
 * requests after invalidation out of an older in-flight fill. */
export function fillCacheOnce<T>(ticket: {key:string;version:string | null}, load: () => Promise<T>): Promise<T> {
  const key = `${ticket.key}:${ticket.version}`;
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  if (inFlight.size >= 128) return load();
  const promise = Promise.resolve().then(load).finally(() => { if (inFlight.get(key) === promise) inFlight.delete(key); });
  inFlight.set(key,promise);
  return promise;
}

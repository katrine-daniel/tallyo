let counter = 0;
/** Short unique id. Uses crypto when available. */
export function uid(prefix = ''): string {
  const c = globalThis.crypto as Crypto | undefined;
  const rnd = c?.randomUUID ? c.randomUUID().replace(/-/g, '').slice(0, 16) : Math.random().toString(36).slice(2, 18);
  counter = (counter + 1) % 1e6;
  return prefix + rnd + counter.toString(36);
}

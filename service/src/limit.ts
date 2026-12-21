// Stops one visitor from using up what the anchor and the network allow us.
const WINDOW_MS = 60_000;

/** Lets each client spend `budget` points a minute. */
export function limiter(budget: number, now = Date.now) {
  let spent = new Map<string, number>();
  let started = now();
  return (client: string, cost: number): boolean => {
    if (now() - started >= WINDOW_MS) {
      spent = new Map();
      started = now();
    }
    const total = (spent.get(client) ?? 0) + cost;
    if (total > budget) return false;
    spent.set(client, total);
    return true;
  };
}

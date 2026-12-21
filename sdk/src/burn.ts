// What Circle's CCTP charges and how much to burn. Kept apart from `cctp.ts`, so
// that showing a price does not load an EVM library.

export const STELLAR_DOMAIN = 27;
export const IRIS = "https://iris-api-sandbox.circle.com";

/** Chains a payer can pay from: their CCTP domain and USDC contract. */
export const routes = {
  base: { domain: 6, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" },
  ethereum: { domain: 0, usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" },
  arc: { domain: 26, usdc: "0x3600000000000000000000000000000000000000" },
} as const;
export type SourceName = keyof typeof routes;

export const isSource = (name: string): name is SourceName => Object.hasOwn(routes, name);

/**
 * What to burn, in 6 decimals, so that at least `required` (7 decimals) is
 * minted on Stellar after Circle's fee, given in hundredths of a basis point.
 */
export function burnAmount(required: bigint, feeRate: bigint) {
  const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b;
  const net = ceil(required, 10n);
  let amount = ceil(net * 1_000_000n, 1_000_000n - feeRate);
  let maxFee = ceil(amount * feeRate, 1_000_000n);
  while (amount - maxFee < net) {
    amount += 1n;
    maxFee = ceil(amount * feeRate, 1_000_000n);
  }
  return { amount, maxFee };
}

// ---------- Circle's fees ----------

/** Calls Circle's API. Returns null for things it does not know (yet). */
export async function iris<T>(path: string, method = "GET"): Promise<T | null> {
  const response = await fetch(IRIS + path, { method, signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Circle API ${response.status} for ${path}`);
  return (await response.json()) as T;
}

export interface Fee {
  finalityThreshold: number;
  /** Basis points, possibly fractional. */
  minimumFee: number;
  forwardFee?: { high: number };
}

export async function fees(from: number, to: number, forward = false): Promise<Fee[]> {
  const path = `/v2/burn/USDC/fees/${from}/${to}${forward ? "?forward=true" : ""}`;
  const found = await iris<Fee[]>(path);
  if (!found?.length) throw new Error(`Circle has no route from domain ${from} to ${to}`);
  return found;
}

/** The burn that pays `required` over Circle's fast route. */
export async function quoteBurn(source: { domain: number }, required: bigint) {
  const [fast] = (await fees(source.domain, STELLAR_DOMAIN)).sort(
    (a, b) => a.finalityThreshold - b.finalityThreshold,
  );
  const feeRate = BigInt(Math.ceil(fast.minimumFee * 100));
  return { ...burnAmount(required, feeRate), finality: fast.finalityThreshold };
}

// Comparing anchors. Each anchor publishes what it supports in its
// stellar.toml (SEP-1) and SEP-38 info. Corridor asks every anchor it knows,
// says why it cannot use those it cannot, and ranks the firm quotes of the
// rest by how much lands per USDC.
//
// Payouts go through one anchor at a time (CASHOUT_ANCHOR), which is the one
// that quotes. The others are shown with the reason they could not be used,
// or as usable once chosen.
import type { AnchorOffer } from "@corridor/sdk";
import { Networks, StellarToml } from "@stellar/stellar-sdk";
import { HOME } from "./anchor.ts";
import { external } from "./stellar.ts";

/** Anchors to ask, by home domain. ANCHORS overrides, comma separated. At most three. */
export const ANCHORS = (process.env.ANCHORS ?? `${HOME},anchor-sep-server-dev.stellar.org`)
  .split(",")
  .map((home) => home.trim())
  .filter(Boolean)
  .slice(0, 3);

export interface Published {
  toml: StellarToml.Api.StellarToml;
  /** Assets in the anchor's SEP-38 info, such as "iso4217:USD". */
  quotes?: string[];
}

const TIMEOUT_MS = 8_000;

/** What `home` publishes. Never throws: an anchor that does not answer is reported as such. */
export async function published(home: string): Promise<Published | string> {
  let toml: StellarToml.Api.StellarToml;
  try {
    toml = await StellarToml.Resolver.resolve(home, { timeout: TIMEOUT_MS });
  } catch {
    return "its stellar.toml did not load";
  }
  if (!toml.ANCHOR_QUOTE_SERVER) return { toml };
  try {
    const response = await fetch(`${toml.ANCHOR_QUOTE_SERVER}/info`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const info = (await response.json()) as { assets?: { asset: string }[] };
    return { toml, quotes: info.assets?.map((a) => a.asset) ?? [] };
  } catch {
    return { toml, quotes: [] };
  }
}

/** Why Corridor cannot cash out to fiat through this anchor, or undefined if it can. */
export function unsuitable(home: string, { toml, quotes }: Published, fiat: string) {
  const usdc = `stellar:USDC:${external.usdcIssuer}`;
  const takesCircleUsdc = toml.CURRENCIES?.some(
    (c) => c.code === "USDC" && c.issuer === external.usdcIssuer,
  );
  if (toml.NETWORK_PASSPHRASE !== Networks.TESTNET) return "it is not on testnet";
  if (!takesCircleUsdc) return "it takes another USDC, not Circle's";
  if (!toml.ANCHOR_QUOTE_SERVER) return "it publishes no firm quotes (SEP-38)";
  if (!quotes?.includes(usdc) || !quotes.includes(`iso4217:${fiat}`)) {
    return `it does not quote USDC to ${fiat}`;
  }
  // Payout accounts sign SEP-45 challenges of one web auth contract only.
  // Elsewhere Corridor signs in with SEP-10, as a shared account with a memo
  // per payee.
  const contractSignIn =
    !!toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT &&
    toml.WEB_AUTH_CONTRACT_ID === external.testAnchorWebAuth;
  if (!contractSignIn && !(toml.WEB_AUTH_ENDPOINT && toml.SIGNING_KEY)) {
    return "it has no sign-in Corridor can use (SEP-10, or SEP-45 with its contract)";
  }
  if (!toml.TRANSFER_SERVER_SEP0024) return "it has no withdrawals (SEP-24)";
  if (home !== HOME && !toml.ACCOUNTS?.length) {
    return "it names no account to pay withdrawals to";
  }
  return undefined;
}

/**
 * Best first: the anchor that needs the least USDC to land the same amount,
 * then those that could not quote, in the order asked.
 */
export function rank(offers: AnchorOffer[]): AnchorOffer[] {
  const quoted = offers.filter((o) => o.usdc !== undefined && !o.unavailable);
  const others = offers.filter((o) => !quoted.includes(o));
  quoted.sort((a, b) => {
    const [x, y] = [BigInt(a.usdc!), BigInt(b.usdc!)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return [...quoted, ...others];
}

/** Published data changes rarely, so each anchor is read once every ten minutes. */
export function anchorDirectory(read = published, ttlMs = 10 * 60_000) {
  const cache = new Map<string, { at: number; value: Promise<Published | string> }>();
  return (home: string) => {
    const hit = cache.get(home);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = read(home);
    cache.set(home, { at: Date.now(), value });
    return value;
  };
}

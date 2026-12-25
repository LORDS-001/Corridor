// Which mainnet anchors could Corridor launch with? For each home domain given,
// reads what the anchor publishes (SEP-1, SEP-24 info, SEP-38 info) and says
// whether it takes Circle's USDC for a withdrawal, and to which currencies.
// Reads public files only, and needs no keys.
//
//   node src/mainnet-anchors.ts example.com other.example
import { Networks, StellarToml } from "@stellar/stellar-sdk";

/** Circle's USDC on the Stellar public network. */
export const MAINNET_USDC = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

const TIMEOUT_MS = 10_000;

export interface Fit {
  /** Currencies the anchor quotes from Circle USDC, such as "NGN". */
  currencies: string[];
  /** What is missing for Corridor's flow. Empty when nothing is. */
  missing: string[];
}

/** What an anchor's published files mean for Corridor. */
export function mainnetFit(
  toml: StellarToml.Api.StellarToml,
  sep24?: { withdraw?: Record<string, { enabled?: boolean }> },
  sep38?: string[],
): Fit {
  const usdc = `stellar:USDC:${MAINNET_USDC}`;
  const missing: string[] = [];
  if (toml.NETWORK_PASSPHRASE !== Networks.PUBLIC) missing.push("not on the public network");
  if (!toml.CURRENCIES?.some((c) => c.code === "USDC" && c.issuer === MAINNET_USDC)) {
    missing.push("does not list Circle USDC");
  }
  if (!toml.WEB_AUTH_ENDPOINT) missing.push("no sign-in (SEP-10)");
  if (!toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT)
    missing.push("no sign-in for contract accounts (SEP-45)");
  if (!toml.TRANSFER_SERVER_SEP0024) missing.push("no withdrawals (SEP-24)");
  else if (!sep24?.withdraw?.USDC?.enabled) missing.push("SEP-24 does not withdraw USDC");
  const quotes = sep38 ?? [];
  if (!toml.ANCHOR_QUOTE_SERVER) missing.push("no firm quotes (SEP-38)");
  else if (!quotes.includes(usdc)) missing.push("SEP-38 does not quote Circle USDC");
  const currencies = quotes.includes(usdc)
    ? quotes.filter((a) => a.startsWith("iso4217:")).map((a) => a.slice(8))
    : [];
  return { currencies, missing };
}

async function json(url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

async function check(home: string): Promise<Fit | string> {
  let toml: StellarToml.Api.StellarToml;
  try {
    toml = await StellarToml.Resolver.resolve(home, { timeout: TIMEOUT_MS });
  } catch {
    return "its stellar.toml did not load";
  }
  const sep24 = toml.TRANSFER_SERVER_SEP0024
    ? await json(`${toml.TRANSFER_SERVER_SEP0024}/info`)
    : undefined;
  const sep38 = toml.ANCHOR_QUOTE_SERVER
    ? ((await json(`${toml.ANCHOR_QUOTE_SERVER}/info`)) as { assets?: { asset: string }[] })
    : undefined;
  return mainnetFit(
    toml,
    sep24,
    sep38?.assets?.map((a) => a.asset),
  );
}

if (import.meta.main) {
  const homes = process.argv.slice(2);
  if (!homes.length) {
    console.error("Usage: node src/mainnet-anchors.ts <home domain> [...]");
    process.exit(1);
  }
  for (const home of homes) {
    const fit = await check(home);
    if (typeof fit === "string") console.log(`${home}: ${fit}`);
    else {
      const to = fit.currencies.length ? fit.currencies.join(", ") : "none";
      const verdict = fit.missing.length ? `missing: ${fit.missing.join("; ")}` : "ready";
      console.log(`${home}: USDC to ${to}. ${verdict}`);
    }
  }
}

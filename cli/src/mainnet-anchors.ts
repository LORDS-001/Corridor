// Which mainnet anchors could Corridor launch with? For each home domain given,
// reads what the anchor publishes (SEP-1, SEP-24 info, SEP-38 info) and says
// whether it takes Circle's USDC for a withdrawal, and to which currencies.
// Reads public files only, and needs no keys.
//
// Sign-in needs SEP-10 only: Corridor signs in as one shared account with a
// memo per payee where an anchor has no SEP-45. --testnet checks testnet
// anchors against testnet USDC instead.
//
//   node src/mainnet-anchors.ts example.com other.example
//   node src/mainnet-anchors.ts --testnet testanchor.stellar.org
import { Networks, StellarToml } from "@stellar/stellar-sdk";
import { external } from "./stellar.ts";

/** Circle's USDC on the Stellar public network. */
export const MAINNET_USDC = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

const TIMEOUT_MS = 10_000;

export interface Fit {
  /** Currencies the anchor quotes from Circle USDC, such as "CAD". */
  currencies: string[];
  /** What is missing for Corridor's flow. Empty when nothing is. */
  missing: string[];
}

/** The network an anchor is checked for, and Circle's USDC there. */
export interface Target {
  name: string;
  passphrase: string;
  usdcIssuer: string;
}
export const PUBLIC: Target = {
  name: "the public network",
  passphrase: Networks.PUBLIC,
  usdcIssuer: MAINNET_USDC,
};
export const TESTNET: Target = {
  name: "testnet",
  passphrase: Networks.TESTNET,
  usdcIssuer: external.usdcIssuer,
};

/** What an anchor's published files mean for Corridor. */
export function mainnetFit(
  toml: StellarToml.Api.StellarToml,
  sep24?: { withdraw?: Record<string, { enabled?: boolean }> },
  sep38?: string[],
  target: Target = PUBLIC,
): Fit {
  const usdc = `stellar:USDC:${target.usdcIssuer}`;
  const missing: string[] = [];
  if (toml.NETWORK_PASSPHRASE !== target.passphrase) missing.push(`not on ${target.name}`);
  if (!toml.CURRENCIES?.some((c) => c.code === "USDC" && c.issuer === target.usdcIssuer)) {
    missing.push("does not list Circle USDC");
  }
  if (!toml.WEB_AUTH_ENDPOINT || !toml.SIGNING_KEY) missing.push("no sign-in (SEP-10)");
  if (!toml.ACCOUNTS?.length) missing.push("names no account to pay withdrawals to (ACCOUNTS)");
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

async function check(home: string, target: Target): Promise<Fit | string> {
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
    target,
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const target = args.includes("--testnet") ? TESTNET : PUBLIC;
  const homes = args.filter((a) => a !== "--testnet");
  if (!homes.length) {
    console.error("Usage: node src/mainnet-anchors.ts <home domain> [...]");
    process.exit(1);
  }
  for (const home of homes) {
    const fit = await check(home, target);
    if (typeof fit === "string") console.log(`${home}: ${fit}`);
    else {
      const to = fit.currencies.length ? fit.currencies.join(", ") : "none";
      const verdict = fit.missing.length ? `missing: ${fit.missing.join("; ")}` : "ready";
      console.log(`${home}: USDC to ${to}. ${verdict}`);
    }
  }
}

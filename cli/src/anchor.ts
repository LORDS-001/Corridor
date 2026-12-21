// Client for SDF's test anchor (testanchor.stellar.org): SEP-45 sign-in for
// contract accounts, SEP-38 firm quotes and SEP-24 withdrawals.
//
// The test anchor's SEP-6 withdrawals never leave "incomplete", so cash-out
// uses SEP-24. A real wallet opens SEP-24's form for the user; here
// `fillTestForm` submits the test anchor's form directly, with test data.
import { setTimeout as sleep } from "node:timers/promises";
import { type AccountSigner, isFor, signEntry } from "@corridor/sdk/account";
import { Address, xdr } from "@stellar/stellar-sdk";
import { external, passphrase, server } from "./stellar.ts";

export const HOME = "testanchor.stellar.org";
const BASE = `https://${HOME}`;
/** The business server behind the test anchor's SEP-24 form. Test anchor only. */
const FORM_SERVER = "https://anchor-reference-server-testanchor.stellar.org";
const USDC = `stellar:USDC:${external.usdcIssuer}`;
const TIMEOUT_MS = 10_000;

async function call<T>(url: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = await response.text();
  if (!response.ok) throw new Error(`anchor ${response.status} for ${url}: ${body.slice(0, 200)}`);
  return JSON.parse(body) as T;
}

// ---------- SEP-45: sign in as a contract account ----------

/**
 * Signs in as `signer.account`. The anchor's challenge asks the account to
 * authorize a call to the anchor's web auth contract, which moves nothing.
 */
export async function signIn(signer: AccountSigner): Promise<string> {
  const query = new URLSearchParams({ account: signer.account, home_domain: HOME });
  const challenge = await call<{ authorization_entries: string }>(`${BASE}/sep45/auth?${query}`);
  const entries = xdr.decodeArray(
    xdr.SorobanAuthorizationEntry,
    challenge.authorization_entries,
    "base64",
  );
  // Sign only a call to the anchor's published web auth contract.
  for (const entry of entries) {
    const fn = entry.rootInvocation.function;
    if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") {
      throw new Error("the anchor's challenge is not a contract call");
    }
    const target = fn.contractFn;
    if (Address.fromScAddress(target.contractAddress).toString() !== external.testAnchorWebAuth) {
      throw new Error("the anchor's challenge calls an unexpected contract");
    }
    if (target.functionName.toString() !== "web_auth_verify") {
      throw new Error("the anchor's challenge calls an unexpected function");
    }
  }
  // The challenge leaves our entry's expiry at 0 for us to fill in. Use the
  // expiry the anchor gave its own entry, or a few minutes from now.
  const expiries = entries.map((entry) => {
    const c = entry.credentials;
    return c.type === "sorobanCredentialsAddress"
      ? c.address.signatureExpirationLedger
      : c.type === "sorobanCredentialsAddressV2"
        ? c.addressV2.signatureExpirationLedger
        : 0;
  });
  let expiry = Math.max(...expiries);
  if (expiry === 0) expiry = (await server.getLatestLedger()).sequence + 60;
  const signed = entries.flatMap((entry) =>
    isFor(entry, signer.account) ? signEntry(entry, signer, expiry, passphrase) : [entry],
  );
  const { token } = await call<{ token: string }>(`${BASE}/sep45/auth`, {
    method: "POST",
    body: JSON.stringify({
      authorization_entries: xdr.encodeArray(xdr.SorobanAuthorizationEntry, signed, "base64"),
    }),
  });
  return token;
}

// ---------- SEP-38: firm quotes ----------

export interface Quote {
  id: string;
  expires_at: string;
  price: string;
  sell_amount: string;
  buy_amount: string;
  fee: { total: string; asset: string };
}

/**
 * A firm quote: what `sell_amount` USDC lands as, or how much USDC it takes to
 * land `buy_amount`. Amounts are decimal strings.
 */
export const firmQuote = (
  token: string,
  amount: { sell_amount: string } | { buy_amount: string },
  fiat = "USD",
) =>
  call<Quote>(`${BASE}/sep38/quote`, {
    method: "POST",
    token,
    body: JSON.stringify({
      sell_asset: USDC,
      buy_asset: `iso4217:${fiat}`,
      context: "sep24",
      ...amount,
    }),
  });

// ---------- SEP-24: withdrawals ----------

export interface Withdrawal {
  id: string;
  status: string;
  amount_in?: string;
  amount_out?: string;
  quote_id?: string;
  withdraw_anchor_account?: string;
  withdraw_memo?: string;
  withdraw_memo_type?: string;
  stellar_transaction_id?: string;
  message?: string;
}

/** Starts a withdrawal bound to `quote`. Returns its ID and form URL. */
export const startWithdrawal = (token: string, account: string, quote: Quote, fiat = "USD") =>
  call<{ id: string; url: string }>(`${BASE}/sep24/transactions/withdraw/interactive`, {
    method: "POST",
    token,
    body: JSON.stringify({
      asset_code: "USDC",
      amount: quote.sell_amount,
      account,
      quote_id: quote.id,
      destination_asset: `iso4217:${fiat}`,
    }),
  });

/**
 * Fills in the test anchor's SEP-24 form with test bank details. Test anchor
 * only: a real anchor's form is for the payee to fill in.
 */
export async function fillTestForm(formUrl: string, amount: string) {
  const formToken = new URL(formUrl).searchParams.get("token");
  if (!formToken) throw new Error("the form URL carries no token");
  const { sessionId } = await call<{ sessionId: string }>(`${FORM_SERVER}/start`, {
    method: "POST",
    token: formToken,
  });
  await call(`${FORM_SERVER}/submit`, {
    method: "POST",
    token: sessionId,
    body: JSON.stringify({
      amount,
      name: "Test",
      surname: "Payee",
      email: "payee@example.com",
      bank: "Test Bank",
      account: "000123456789",
    }),
  });
}

export const withdrawal = async (token: string, id: string) =>
  (await call<{ transaction: Withdrawal }>(`${BASE}/sep24/transaction?id=${id}`, { token }))
    .transaction;

/** Polls until the withdrawal reaches one of `statuses`. */
export async function waitFor(token: string, id: string, statuses: string[], minutes = 5) {
  const deadline = Date.now() + minutes * 60_000;
  for (;;) {
    const tx = await withdrawal(token, id);
    if (statuses.includes(tx.status)) return tx;
    if (["error", "expired", "refunded", "no_market"].includes(tx.status)) {
      throw new Error(`withdrawal ${id} ended ${tx.status}: ${tx.message ?? ""}`);
    }
    if (Date.now() > deadline) throw new Error(`withdrawal ${id} stuck at ${tx.status}`);
    await sleep(2_000);
  }
}

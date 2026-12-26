// Client for a Stellar anchor: sign-in (SEP-45 or SEP-10), SEP-38 firm quotes
// and SEP-24 withdrawals.
//
// By default the anchor is SDF's test anchor (testanchor.stellar.org).
// CASHOUT_ANCHOR names another one by its home domain, which is then read from
// its stellar.toml.
//
// Sign-in. A payout account is a contract (C...). Where the anchor offers SEP-45
// with the web auth contract that cashout_policy lets payout accounts sign for,
// the payout account signs in as itself. Elsewhere Corridor signs in with
// SEP-10 as one shared account, the cash-out key, with a memo for each payee:
// the "shared account" pattern custodial wallets use. The anchor then knows
// each payee as its own customer, for KYC and limits.
//
// Forms. A SEP-24 withdrawal opens a form at the anchor, for KYC and bank
// details. The test anchor's form takes test data, so Corridor fills it in.
// At a real anchor the payee fills it in; see `payeeFillsForm`.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type AccountSigner, signEntries } from "@corridor/sdk/account";
import { Address, type Keypair, StellarToml, WebAuth, xdr } from "@stellar/stellar-sdk";
import { external, passphrase, server } from "./stellar.ts";

export const HOME = "testanchor.stellar.org";
const TIMEOUT_MS = 10_000;

/** What Corridor needs to know about an anchor. */
export interface Anchor {
  home: string;
  /** Where withdrawals are paid. Each request records it, and the policy pays nowhere else. */
  account: string;
  /** SEP-10. */
  webAuth?: string;
  signingKey?: string;
  /** SEP-45. */
  contractAuth?: string;
  contractId?: string;
  sep24: string;
  sep38: string;
  /** USDC per withdrawal, in whole USDC. */
  limits: { min: bigint; max: bigint };
  /** The business server behind a form Corridor may fill in with test data. Test anchor only. */
  testForm?: string;
}

export const TEST_ANCHOR: Anchor = {
  home: HOME,
  account: external.testAnchorAccount,
  webAuth: `https://${HOME}/auth`,
  signingKey: "GCHLHDBOKG2JWMJQBTLSL5XG6NO7ESXI2TAQKZXCXWXB5WI2X6W233PR",
  contractAuth: `https://${HOME}/sep45/auth`,
  contractId: external.testAnchorWebAuth,
  sep24: `https://${HOME}/sep24`,
  sep38: `https://${HOME}/sep38`,
  limits: { min: 1n, max: 10n },
  testForm: "https://anchor-reference-server-testanchor.stellar.org",
};

const usdc = () => `stellar:USDC:${external.usdcIssuer}`;

/** Reads an anchor from its stellar.toml and SEP-24 info. */
export async function describeAnchor(home: string): Promise<Anchor> {
  if (home === HOME) return TEST_ANCHOR;
  const toml = await StellarToml.Resolver.resolve(home, { timeout: TIMEOUT_MS });
  const need = (value: string | undefined, what: string) => {
    if (!value) throw new Error(`${home} publishes no ${what}`);
    return value;
  };
  const sep24 = need(toml.TRANSFER_SERVER_SEP0024, "SEP-24 withdrawals");
  const info = await call<{
    withdraw?: Record<string, { min_amount?: number; max_amount?: number }>;
  }>(`${sep24}/info`);
  const limits = info.withdraw?.USDC ?? {};
  return {
    home,
    account: need(toml.ACCOUNTS?.[0], "account to pay withdrawals to (ACCOUNTS)"),
    webAuth: toml.WEB_AUTH_ENDPOINT,
    signingKey: toml.SIGNING_KEY,
    contractAuth: toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT,
    contractId: toml.WEB_AUTH_CONTRACT_ID,
    sep24,
    sep38: need(toml.ANCHOR_QUOTE_SERVER, "firm quotes (SEP-38)"),
    limits: {
      min: BigInt(Math.ceil(limits.min_amount ?? 1)),
      max: BigInt(Math.floor(limits.max_amount ?? 10)),
    },
  };
}

let chosen: Promise<Anchor> | undefined;
/** The anchor payouts go through: CASHOUT_ANCHOR, or the test anchor. */
export function payoutAnchor(): Promise<Anchor> {
  chosen ??= describeAnchor(process.env.CASHOUT_ANCHOR?.trim() || HOME);
  return chosen;
}

/**
 * Whether the payee fills in the anchor's form. Always, except at the test
 * anchor, whose form Corridor fills in unless CASHOUT_FORM=payee.
 */
export const payeeFillsForm = (anchor: Anchor) =>
  !anchor.testForm || process.env.CASHOUT_FORM === "payee";

async function call<T>(url: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = await response.text();
  if (!response.ok) throw new Error(`anchor ${response.status} for ${url}: ${body.slice(0, 200)}`);
  return JSON.parse(body) as T;
}

/** A signed-in session at an anchor. */
export interface Session {
  anchor: Anchor;
  token: string;
  /** Signed in with SEP-10 as the shared account, not as the payout account. */
  shared: boolean;
}

/**
 * Signs in for `signer.account`: as the payout account itself with SEP-45
 * where the anchor allows it, else with SEP-10 as `signer`'s key plus the
 * payee's memo. CASHOUT_SIGN_IN=sep10 uses SEP-10 everywhere.
 */
export async function signIn(signer: AccountSigner, anchor?: Anchor): Promise<Session> {
  const at = anchor ?? (await payoutAnchor());
  const shared = !usesContractSignIn(at);
  const token = shared ? await signInShared(signer, at) : await signInContract(signer, at);
  return { anchor: at, token, shared };
}

/** SEP-45 only works with the web auth contract that cashout_policy allows. */
export const usesContractSignIn = (anchor: Anchor) =>
  process.env.CASHOUT_SIGN_IN !== "sep10" &&
  !!anchor.contractAuth &&
  anchor.contractId === external.testAnchorWebAuth;

// ---------- SEP-45: sign in as a contract account ----------

/**
 * The anchor's challenge asks the account to authorize a call to the anchor's
 * web auth contract, which moves nothing.
 */
async function signInContract(signer: AccountSigner, anchor: Anchor): Promise<string> {
  const query = new URLSearchParams({ account: signer.account, home_domain: anchor.home });
  const challenge = await call<{ authorization_entries: string }>(
    `${anchor.contractAuth}?${query}`,
  );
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
    if (Address.fromScAddress(target.contractAddress).toString() !== anchor.contractId) {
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
  const signed = await signEntries(entries, signer, expiry, passphrase);
  const { token } = await call<{ token: string }>(anchor.contractAuth!, {
    method: "POST",
    body: JSON.stringify({
      authorization_entries: xdr.encodeArray(xdr.SorobanAuthorizationEntry, signed, "base64"),
    }),
  });
  return token;
}

// ---------- SEP-10: one shared account, a memo per payee ----------

/** The memo a payout account is known by at an anchor: 63 bits of its address's hash. */
export function memoFor(account: string): string {
  const digest = createHash("sha256").update(account).digest();
  return (digest.readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn).toString();
}

async function signInShared(signer: AccountSigner, anchor: Anchor): Promise<string> {
  if (!anchor.webAuth || !anchor.signingKey) throw new Error(`${anchor.home} has no sign-in`);
  if (!("key" in signer)) throw new Error("SEP-10 sign-in needs a key that signs");
  const key: Keypair = signer.key;
  const memo = memoFor(signer.account);
  const query = new URLSearchParams({
    account: key.publicKey(),
    memo,
    home_domain: anchor.home,
  });
  const { transaction } = await call<{ transaction: string }>(`${anchor.webAuth}?${query}`);
  // Checks the anchor signed it, for this home domain, and that it asks for
  // nothing but a sign-in: no operation in it can move money.
  const read = WebAuth.readChallengeTx(
    transaction,
    anchor.signingKey,
    passphrase,
    anchor.home,
    new URL(anchor.webAuth).hostname,
  );
  if (read.clientAccountID !== key.publicKey())
    throw new Error("the challenge is for another account");
  if (read.memo !== memo) throw new Error("the challenge carries another memo");
  read.tx.sign(key);
  const { token } = await call<{ token: string }>(anchor.webAuth, {
    method: "POST",
    body: JSON.stringify({ transaction: read.tx.toXDR() }),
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
  /** Such as "iso4217:USD". */
  buy_asset?: string;
  fee: { total: string; asset: string };
}

/** The currency a quote lands in. */
export const fiatOf = (quote: Pick<Quote, "buy_asset">) =>
  quote.buy_asset?.startsWith("iso4217:") ? quote.buy_asset.slice(8) : "USD";

/**
 * A firm quote: what `sell_amount` USDC lands as, or how much USDC it takes to
 * land `buy_amount`. Amounts are decimal strings.
 */
export const firmQuote = (
  { anchor, token }: Session,
  amount: { sell_amount: string } | { buy_amount: string },
  fiat = "USD",
) =>
  call<Quote>(`${anchor.sep38}/quote`, {
    method: "POST",
    token,
    body: JSON.stringify({
      sell_asset: usdc(),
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
  more_info_url?: string;
  message?: string;
}

/** Starts a withdrawal bound to `quote`. Returns its ID and form URL. */
export const startWithdrawal = (
  { anchor, token, shared }: Session,
  account: string,
  quote: Quote,
  fiat = fiatOf(quote),
) =>
  call<{ id: string; url: string }>(`${anchor.sep24}/transactions/withdraw/interactive`, {
    method: "POST",
    token,
    body: JSON.stringify({
      asset_code: "USDC",
      amount: quote.sell_amount,
      // The payout account sends the USDC. A shared session may only name
      // the account it signed in as, and the anchor knows the payee by memo.
      ...(shared ? {} : { account }),
      quote_id: quote.id,
      destination_asset: `iso4217:${fiat}`,
    }),
  });

/**
 * Fills in the test anchor's SEP-24 form with test bank details: what the
 * payee would type. Test anchor only.
 */
export async function fillTestForm(anchor: Anchor, formUrl: string, amount: string) {
  if (!anchor.testForm) throw new Error(`${anchor.home}'s form is for the payee to fill in`);
  const formToken = new URL(formUrl).searchParams.get("token");
  if (!formToken) throw new Error("the form URL carries no token");
  const { sessionId } = await call<{ sessionId: string }>(`${anchor.testForm}/start`, {
    method: "POST",
    token: formToken,
  });
  await call(`${anchor.testForm}/submit`, {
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

export const withdrawal = async ({ anchor, token }: Session, id: string) =>
  (await call<{ transaction: Withdrawal }>(`${anchor.sep24}/transaction?id=${id}`, { token }))
    .transaction;

/** Statuses after which a withdrawal goes no further. */
export const ENDED = ["error", "expired", "refunded", "no_market"];

/** Polls until the withdrawal reaches one of `statuses`. */
export async function waitFor(session: Session, id: string, statuses: string[], minutes = 5) {
  const deadline = Date.now() + minutes * 60_000;
  for (;;) {
    const tx = await withdrawal(session, id);
    if (statuses.includes(tx.status)) return tx;
    if (ENDED.includes(tx.status)) {
      throw new Error(`withdrawal ${id} ended ${tx.status}: ${tx.message ?? ""}`);
    }
    if (Date.now() > deadline) throw new Error(`withdrawal ${id} stuck at ${tx.status}`);
    await sleep(2_000);
  }
}

// Attack lab. Submits each bad payment to the live contracts, checks that it
// fails for the expected reason, and records the failed transaction's hash.
//
//   node src/attack.ts              every attack
//   node src/attack.ts feeds pool   only these lanes
//
// Lanes run at the same time and use separate accounts. `paused` runs last,
// because pausing the router would block the others.
import { setTimeout as sleep } from "node:timers/promises";
import { buildAsAccount, withArgs } from "@corridor/sdk/account";
import { sources } from "@corridor/sdk/cctp";
import { Address, Asset, type Keypair, nativeToScVal, StrKey } from "@stellar/stellar-sdk";
import { cashOut, demoCashout, muxed, statusOf } from "./cashout.ts";
import { attested, MINT_RECIPIENT } from "./cctp.ts";
import { blocked, contractKey, edit, forceSettle, i128, recordAttack } from "./lab.ts";
import { payInUsdc, quotedRequest } from "./payout.ts";
import { alignPool, swap } from "./pools.ts";
import {
  call,
  connect,
  createRequest,
  external,
  hex,
  loadDeployment,
  network,
  ONE,
  passphrase,
  prepare,
  read,
  server,
} from "./stellar.ts";
import { LAB, wallets } from "./wallets.ts";

const DOLLAR_14 = 100_000_000_000_000n;

const d = loadDeployment();
const keys = await wallets("admin", "payee", "payer", "relayer", "cashout", ...LAB);
const { admin } = keys;
const routerId = d.contracts.router.id;
const router = await connect(routerId, admin);
const asked = 10n * ONE;
const coinAmount = (102n * ONE) / 10n;

const request = async (payee: Keypair, seconds?: number) =>
  (await createRequest(await connect(routerId, payee), payee, admin.publicKey(), asked, seconds))
    .value;

/** Simulates a valid payment and returns it unsent. */
const preparePayment = async (
  payer: Keypair,
  id: Uint8Array,
  asset = external.usdc,
  amount = asked,
  minUsdc = 0n,
) =>
  prepare(await connect(routerId, payer), "pay", {
    payer: payer.publicKey(),
    id,
    asset,
    amount_in: amount,
    min_usdc: minUsdc,
  });

/** A1-A3: the coin's price feeds go wrong after the payment was prepared. */
async function feeds() {
  const { payer, labPayeeA: payee } = keys;
  const coin = d.coins.tUSDX.contract;
  const [feedA, feedB, guard] = await Promise.all([
    connect(d.contracts.testPriceFeedA.id, admin),
    connect(d.contracts.testPriceFeedB.id, admin),
    connect(d.contracts.priceGuard.id, admin),
  ]);
  const clock = () => BigInt(Math.floor(Date.now() / 1_000));
  const setPrice = (feed: typeof feedA, cents: bigint, timestamp = clock()) =>
    call(feed, "set_price", { symbol: "USDX", price: (DOLLAR_14 * cents) / 100n, timestamp });
  const reset = async () => {
    await setPrice(feedA, 100n);
    await setPrice(feedB, 100n);
  };

  // An earlier run may have been interrupted halfway.
  const healthy = await read(guard, "check_peg", { asset: coin }).then(
    () => true,
    () => false,
  );
  if (!healthy) await reset();
  await alignPool(admin, coin, coinAmount);

  try {
    let tx = await preparePayment(payer, await request(payee), coin, coinAmount);
    await setPrice(feedA, 95n);
    await setPrice(feedB, 95n);
    await blocked("A1", "Pay with a coin trading at $0.95", "PegBroken", tx, payer, router);

    let [id] = await Promise.all([request(payee), reset()]);
    tx = await preparePayment(payer, id, coin, coinAmount);
    await setPrice(feedB, 100n, 1n);
    await blocked("A2", "Pay while an oracle price is stale", "StaleOracle", tx, payer, router);

    [id] = await Promise.all([request(payee), setPrice(feedB, 100n)]);
    tx = await preparePayment(payer, id, coin, coinAmount);
    await setPrice(feedB, 95n);
    await blocked("A3", "Pay while the oracles disagree", "QuorumFailed", tx, payer, router);
  } finally {
    await reset();
  }
}

/** A4, A5, A9: the swap goes wrong, or the coin is swapped for another. */
async function pool() {
  const { labTrader: trader, labCoinPayer: payer, labPayeeB: payee } = keys;
  const coin = d.coins.tPYUSD.contract;
  for (const [id, attack, expected, minUsdc] of [
    ["A4", "Pay through a manipulated pool", "RateDeviation", 0n],
    ["A5", "Take a swap below the payer's minimum", "SlippageExceeded", asked],
  ] as const) {
    const [requestId] = await Promise.all([request(payee), alignPool(trader, coin, coinAmount)]);
    const tx = await preparePayment(payer, requestId, coin, coinAmount, minUsdc);
    const proceeds = await swap(trader, coin, external.usdc, 300n * ONE);
    try {
      await blocked(id, attack, expected, tx, payer, router);
    } finally {
      await swap(trader, external.usdc, coin, proceeds);
    }
  }

  const [open] = await Promise.all([request(payee), alignPool(trader, coin, coinAmount)]);
  const xlm = Asset.native().contractId(passphrase);
  let tx = await preparePayment(payer, open, coin, coinAmount);
  tx = edit(tx, contractKey(coin), contractKey(xlm));
  await blocked("A9", "Pay with a coin that is not allowed", "AssetNotAllowed", tx, payer, router);
}

/** A6-A8, A12: the request is not payable, or the amount is wrong. */
async function requests() {
  const { labPayer: payer, labRival: rival, labPayeeC: payee } = keys;
  const open = await request(payee);
  let tx = edit(await preparePayment(payer, open), i128(asked), i128(asked - 1n));
  const underpay = "Underpay by the smallest possible unit";
  await blocked("A8", underpay, "InsufficientPayment", tx, payer, router);

  const contested = await request(payee);
  tx = await preparePayment(payer, contested);
  await payInUsdc(routerId, rival, contested);
  await blocked("A7", "Pay a request that is already paid", "NotOpen", tx, payer, router);

  const lifetime = 20;
  const deadline = Math.floor(Date.now() / 1_000) + lifetime;
  const expired = await request(payee, lifetime);
  tx = await preparePayment(payer, expired);
  while (Number((await server.getLatestLedger()).closeTime) <= deadline + 1) await sleep(1_000);
  await blocked("A6", "Pay after the deadline", "RequestExpired", tx, payer, router);

  tx = await prepare(await connect(routerId, payer), "expire", { id: expired });
  tx = edit(tx, hex(expired), hex(open));
  await blocked("A12", "Expire an open request early", "NotExpired", tx, payer, router);
}

/** A10, A11: abuse a real cross-chain payment that crosschain.ts settled. */
async function crosschain() {
  const { relayer } = keys;
  const settled = d.cctp?.find((p) => p.outcome === "settled");
  if (!settled) throw new Error("run crosschain.ts first, A10 and A11 need a settled payment");
  const { domain } = sources[settled.source as keyof typeof sources];
  const original = (await attested(domain, settled.burn))?.[0];
  if (!original) throw new Error(`Circle no longer serves the message of ${settled.burn}`);
  let tx = await forceSettle(relayer, original);
  await blocked("A10", "Replay a CCTP payment", "MessageUsed", tx, relayer, router);

  const redirected = Buffer.from(original.message);
  redirected.set(StrKey.decodeContract(d.contracts.priceGuard.id), MINT_RECIPIENT);
  tx = await forceSettle(relayer, { ...original, message: redirected });
  const elsewhere = "Settle with CCTP money sent elsewhere";
  await blocked("A11", elsewhere, "WrongRecipient", tx, relayer, router);
}

/**
 * A14-A16: the payee's smart account lets the cash-out key send one paid
 * request's USDC to that request's anchor, and nothing else (cashout_policy).
 */
async function cashout() {
  const { payee, labBuyer: buyer } = keys;
  const c = await demoCashout();
  const account = c.signer.account;
  const policy = await connect(d.contracts.cashoutPolicy.id, buyer);

  const { id } = await quotedRequest(c, payee);
  await payInUsdc(routerId, buyer, id);
  await call(policy, "arm", { account, request_id: id });
  const from = new Address(account).toScVal();
  const anchor = new Address(muxed(external.testAnchorAccount, "1")).toScVal();
  const elsewhere = new Address(admin.publicKey()).toScVal();
  const usdc = (v: bigint) => nativeToScVal(v, { type: "i128" });
  const transfer = () =>
    buildAsAccount(
      network,
      { contract: external.usdc, method: "transfer", args: [from, anchor, usdc(asked)] },
      c.signer,
      buyer.publicKey(),
    );

  let tx = await withArgs(await transfer(), [from, elsewhere, usdc(asked)], c.signer, passphrase);
  const wrongAnchor = "Cash out to an anchor the payee did not choose";
  await blocked("A14", wrongAnchor, "AnchorNotAllowed", tx, buyer, policy);
  tx = await withArgs(await transfer(), [from, anchor, usdc(asked + 1n)], c.signer, passphrase);
  await blocked("A15", "Cash out more than the request paid", "OverLimit", tx, buyer, policy);

  // A16 is not a forged transaction: the rate moves against the payee. The
  // locked quote expires and the new one is below the floor, so the request is
  // held instead of paid out. The test anchor's rate is fixed, so the floor is
  // set 1 cent above it to stage the fall.
  const staged = await quotedRequest(c, payee, { floorAboveQuote: true, quoteSeconds: 20 });
  await payInUsdc(routerId, buyer, staged.id);
  const job = await cashOut(hex(staged.id), c);
  const after = await read<{ status: number }>(router, "get_request", { id: staged.id });
  if (job.state !== "held" || !job.held || statusOf(after) !== "Held" || job.payment) {
    throw new Error(`A16: expected a hold, got ${job.state} / ${statusOf(after)}`);
  }
  const attack = "Cash out after the rate fell below the floor";
  recordAttack({ id: "A16", attack, error: "Held", hash: job.held });
}

/** A13: pay while the router is paused. */
async function paused() {
  const { payer, labPayeeA: payee } = keys;
  const tx = await preparePayment(payer, await request(payee));
  await call(router, "set_paused", { paused: true });
  try {
    await blocked("A13", "Pay while the router is paused", "Paused", tx, payer, router);
  } finally {
    await call(router, "set_paused", { paused: false });
  }
}

const lanes = { feeds, pool, requests, crosschain, cashout };
const chosen = process.argv.slice(2);
const unknown = chosen.filter((name) => name !== "paused" && !Object.hasOwn(lanes, name));
if (unknown.length)
  throw new Error(`unknown lane ${unknown}. Pick from ${Object.keys(lanes)},paused`);
const wants = (name: string) => !chosen.length || chosen.includes(name);

// Every lane finishes its cleanup, even when another one fails.
const results = await Promise.allSettled(
  Object.entries(lanes)
    .filter(([name]) => wants(name))
    .map(([, run]) => run()),
);
const failures = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
if (failures.length) throw new AggregateError(failures, failures.map(String).join("\n"));
if (wants("paused")) await paused();
console.log("\nEvery attack failed as expected. Recorded in deployments.json");

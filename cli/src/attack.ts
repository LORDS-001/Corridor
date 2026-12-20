// Attack lab. Submits each bad payment to the live contracts, checks that it
// fails for the expected reason, and records the failed transaction's hash.
//
// A wallet would refuse to send these, because they fail in simulation. So each
// attack simulates a valid call, then either changes the world underneath it or
// edits the call itself, and submits it anyway.
import { setTimeout as sleep } from "node:timers/promises";
import {
  Asset,
  Contract,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  TransactionBuilder,
  nativeToScVal,
  type rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { type Attested, MINT_RECIPIENT, attested, nonceOf, sources } from "./cctp.ts";
import {
  ONE,
  accounts,
  call,
  connect,
  createRequest,
  type Deployment,
  external,
  hex,
  loadDeployment,
  passphrase,
  prepare,
  saveDeployment,
  server,
  submit,
} from "./stellar.ts";

const DOLLAR_14 = 100_000_000_000_000n;

const d = loadDeployment();
const { admin, payee, payer } = await accounts("admin", "payee", "payer");
const routerId = d.contracts.router.id;
const [asPayee, asPayer, asAdmin, soroswap, feedA, feedB] = await Promise.all([
  connect(routerId, payee),
  connect(routerId, payer),
  connect(routerId, admin),
  connect(external.soroswapRouter, admin),
  connect(d.contracts.testPriceFeedA.id, admin),
  connect(d.contracts.testPriceFeedB.id, admin),
]);
const coin = d.coins.tUSDX.contract;
const asked = 10n * ONE;
const coinAmount = (102n * ONE) / 10n;
const codes = new Map(asPayer.spec.errorCases().map((e) => [e.value, e.name.toString()]));

// ---------- building blocks ----------

const request = async (seconds?: number) =>
  (await createRequest(asPayee, payee, admin.publicKey(), asked, seconds)).value;

const payment = (id: Uint8Array, asset: string, amount: bigint, minUsdc = 0n, who = payer) => ({
  payer: who.publicKey(),
  id,
  asset,
  amount_in: amount,
  min_usdc: minUsdc,
});

const prepareCoinPayment = async (minUsdc = 0n) =>
  prepare(asPayer, "pay", payment(await request(), coin, coinAmount, minUsdc));

const clock = () => BigInt(Math.floor(Date.now() / 1_000));
const setPrice = (feed: typeof feedA, cents: bigint, timestamp = clock()) =>
  call(feed, "set_price", { symbol: "USDX", price: (DOLLAR_14 * cents) / 100n, timestamp });

/** Swaps straight on Soroswap, moving the pool's price. Returns the proceeds. */
async function pushPool(from: string, to: string, amount: bigint) {
  const { value } = await call<{ unwrap(): bigint[] }>(soroswap, "swap_exact_tokens_for_tokens", {
    amount_in: amount,
    amount_out_min: 0n,
    path: [from, to],
    to: admin.publicKey(),
    deadline: clock() + 600n,
  });
  return value.unwrap()[1];
}

/** Replaces raw values everywhere in a transaction, including its footprint. */
function edit(tx: Transaction, from: string, to: string): Transaction {
  const raw = Buffer.from(tx.toXDR(), "base64").toString("hex");
  if (!raw.includes(from)) throw new Error("nothing to edit in the transaction");
  const edited = Buffer.from(raw.replaceAll(from, to), "hex").toString("base64");
  return TransactionBuilder.fromXDR(edited, passphrase) as Transaction;
}
const i128 = (v: bigint) => v.toString(16).padStart(32, "0");
const contractKey = (id: string) => hex(StrKey.decodeContract(id));

/**
 * A `settle_cctp` call that fails from the start, so it cannot be simulated.
 * Lists by hand the storage the router reads before it refuses the message.
 */
async function forceSettle({ message, attestation }: Attested): Promise<Transaction> {
  const router = new Contract(routerId);
  const code = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(d.contracts.router.wasmHash, "hex") }),
  );
  const used = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: router.address().toScAddress(),
      key: xdr.ScVal.scvVec([
        nativeToScVal("CctpUsed", { type: "symbol" }),
        nativeToScVal(nonceOf(message)),
      ]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
  const source = await server.getAccount(payer.publicKey());
  return new TransactionBuilder(source, { fee: "100000", networkPassphrase: passphrase })
    .addOperation(
      router.call("settle_cctp", nativeToScVal(message), nativeToScVal(attestation)),
    )
    .setSorobanData(
      new SorobanDataBuilder()
        .setReadOnly([router.getFootprint(), code, used])
        .setResources(20_000_000, 100_000, 0)
        .setResourceFee(ONE / 5n)
        .build(),
    )
    .setTimeout(300)
    .build();
}

async function ledgerTimeAfter(unixSeconds: number) {
  while (Number((await server.getLatestLedger()).closeTime) <= unixSeconds) await sleep(1_000);
}

// ---------- running one attack ----------

const attacks: Deployment["attacks"] = [];

/** The last contract error the router raised, as recorded on the ledger. */
function routerError(result: rpc.Api.GetFailedTransactionResponse): number | undefined {
  const raised = (result.diagnosticEventsXdr ?? [])
    .map(({ event }) => event)
    .filter((e) => e.contractId && StrKey.encodeContract(e.contractId.toBytes()) === routerId)
    .map((e) => e.body.v0.topics.map((topic) => scValToNative(topic)))
    .filter(([kind, error]) => kind === "error" && error.type === "contract");
  return raised.at(-1)?.[1].code;
}

async function blocked(id: string, attack: string, expected: string, tx: Transaction) {
  const { hash, result } = await submit(tx, payer);
  if (result.status !== "FAILED") throw new Error(`${id}: ${hash} was not blocked`);
  // Failing is not enough: it must fail for the reason we claim.
  const code = routerError(result);
  const error = code === undefined ? undefined : codes.get(code);
  if (code === undefined || error !== expected) {
    throw new Error(`${id}: expected ${expected}, got ${error ?? code} in ${hash}`);
  }
  attacks.push({ id, attack, error, code, hash });
  console.log(`${id.padEnd(4)}blocked  ${`${error} #${code}`.padEnd(26)}${attack}\n    ${hash}`);
}

// ---------- the attacks ----------

// Start from a healthy coin in case an earlier run was interrupted.
await setPrice(feedA, 100n);
await setPrice(feedB, 100n);

try {
  let tx = await prepareCoinPayment();
  await setPrice(feedA, 95n);
  await setPrice(feedB, 95n);
  await blocked("A1", "Pay with a coin trading at $0.95", "PegBroken", tx);
  await setPrice(feedA, 100n);

  await setPrice(feedB, 100n);
  tx = await prepareCoinPayment();
  await setPrice(feedB, 100n, 1n);
  await blocked("A2", "Pay while an oracle price is stale", "StaleOracle", tx);

  await setPrice(feedB, 100n);
  tx = await prepareCoinPayment();
  await setPrice(feedB, 95n);
  await blocked("A3", "Pay while the oracles disagree", "QuorumFailed", tx);
} finally {
  await setPrice(feedA, 100n);
  await setPrice(feedB, 100n);
}

for (const [id, attack, expected, minUsdc] of [
  ["A4", "Pay through a manipulated pool", "RateDeviation", 0n],
  ["A5", "Take a swap below the payer's minimum", "SlippageExceeded", asked],
] as const) {
  const tx = await prepareCoinPayment(minUsdc);
  const proceeds = await pushPool(coin, external.usdc, 300n * ONE);
  try {
    await blocked(id, attack, expected, tx);
  } finally {
    await pushPool(external.usdc, coin, proceeds);
  }
}

const lifetime = 30;
const deadline = Math.floor(Date.now() / 1_000) + lifetime;
const expired = await request(lifetime);
let tx = await prepare(asPayer, "pay", payment(expired, external.usdc, asked));
await ledgerTimeAfter(deadline + 1);
await blocked("A6", "Pay after the deadline", "RequestExpired", tx);

const contested = await request();
tx = await prepare(asPayer, "pay", payment(contested, external.usdc, asked));
await call(asAdmin, "pay", payment(contested, external.usdc, asked, 0n, admin));
await blocked("A7", "Pay a request that is already paid", "NotOpen", tx);

const open = await request();
tx = await prepare(asPayer, "pay", payment(open, external.usdc, asked));
tx = edit(tx, i128(asked), i128(asked - 1n));
await blocked("A8", "Underpay by the smallest possible unit", "InsufficientPayment", tx);

const xlm = Asset.native().contractId(passphrase);
tx = await prepare(asPayer, "pay", payment(open, coin, coinAmount));
tx = edit(tx, contractKey(coin), contractKey(xlm));
await blocked("A9", "Pay with a coin that is not allowed", "AssetNotAllowed", tx);

// Both use a real payment that already settled, recorded by crosschain.ts.
const settled = d.cctp?.find((p) => p.outcome === "settled");
if (!settled) throw new Error("run crosschain.ts first, A10 and A11 need a settled payment");
const { domain } = sources[settled.source as keyof typeof sources];
const original = (await attested(domain, settled.burn))?.[0];
if (!original) throw new Error(`Circle no longer serves the message of ${settled.burn}`);
await blocked("A10", "Replay a CCTP payment", "MessageUsed", await forceSettle(original));

const redirected = Buffer.from(original.message);
StrKey.decodeContract(d.contracts.priceGuard.id).forEach((byte, i) => {
  redirected[MINT_RECIPIENT + i] = byte;
});
tx = await forceSettle({ ...original, message: redirected });
await blocked("A11", "Settle with CCTP money sent elsewhere", "WrongRecipient", tx);

tx = edit(await prepare(asPayer, "expire", { id: expired }), hex(expired), hex(open));
await blocked("A12", "Expire an open request early", "NotExpired", tx);

tx = await prepare(asPayer, "pay", payment(open, external.usdc, asked));
await call(asAdmin, "set_paused", { paused: true });
try {
  await blocked("A13", "Pay while the router is paused", "Paused", tx);
} finally {
  await call(asAdmin, "set_paused", { paused: false });
}

saveDeployment({ ...loadDeployment(), attacks });
console.log(`\n${attacks.length} attacks, all blocked. Recorded in deployments.json`);

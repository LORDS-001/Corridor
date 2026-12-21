// Deploys Corridor to testnet with its oracles, test coins and Soroswap pools,
// then writes deployments.json. Run `stellar contract build` first. Running it
// again deploys fresh contracts but reuses the test coins and their pools.
import { existsSync, readFileSync } from "node:fs";
import {
  Address,
  Asset,
  type Keypair,
  Operation,
  contract,
  hash,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { signerScVal } from "./smartaccount.ts";
import {
  ONE,
  accounts,
  call,
  connect,
  contractExists,
  type Deployment,
  external,
  hex,
  loadDeployment,
  passphrase,
  read,
  root,
  saveDeployment,
  send,
  signing,
} from "./stellar.ts";

const POOL_SIZE = 3_000n;
const DAY = 86_400n;
const DOLLAR_14 = 100_000_000_000_000n;

const { admin, payee, payer, cashout } = await accounts("admin", "payee", "payer", "cashout");
const usdc = new Asset("USDC", external.usdcIssuer);
const tPYUSD = new Asset("tPYUSD", admin.publicKey());
const tUSDX = new Asset("tUSDX", admin.publicKey());

const previous = existsSync(`${root}deployments.json`) ? loadDeployment().transactions : [];
const transactions: Deployment["transactions"] = [];
const record = (step: string, txHash: string) => {
  transactions.push({ step, hash: txHash });
  console.log(`${step.padEnd(44)} ${txHash}`);
};

/** Carries over the record of a step that an earlier run already did. */
const reuse = (step: string) => {
  const done = previous.find((t) => t.step === step);
  if (done) record(step, done.hash);
};

// ---------- trustlines and balances ----------

const soroswap = await connect(external.soroswapRouter, admin);
const coins = await Promise.all(
  [tPYUSD, tUSDX].map(async (asset) => {
    const token = asset.contractId(passphrase);
    const pool = await read<{ unwrap(): string }>(soroswap, "router_pair_for", {
      token_a: token,
      token_b: external.usdc,
    });
    const [hasToken, hasPool] = await Promise.all([token, pool.unwrap()].map(contractExists));
    return { asset, token, hasToken, hasPool };
  }),
);
const missingPools = BigInt(coins.filter((c) => !c.hasPool).length);

const trust = (asset: Asset) => Operation.changeTrust({ asset });
const buyUsdc = (who: Keypair, amount: bigint, maxXlm: string) =>
  Operation.pathPaymentStrictReceive({
    sendAsset: Asset.native(),
    sendMax: maxXlm,
    destination: who.publicKey(),
    destAsset: usdc,
    destAmount: amount.toString(),
  });

await Promise.all([
  send(admin, trust(usdc), buyUsdc(admin, POOL_SIZE * missingPools + 100n, "6000")),
  send(payee, trust(usdc)),
  send(payer, trust(usdc), trust(tPYUSD), trust(tUSDX), buyUsdc(payer, 200n, "1000")),
]);
await send(
  admin,
  ...[tPYUSD, tUSDX].map((asset) =>
    Operation.payment({ destination: payer.publicKey(), asset, amount: "1000" }),
  ),
);

// ---------- contracts ----------

async function upload(name: string) {
  const wasm = readFileSync(`${root}target/wasm32v1-none/release/corridor_${name}.wasm`);
  const { hash: txHash } = await send(admin, Operation.uploadContractWasm({ wasm }));
  record(`upload ${name}`, txHash);
  return hex(hash(wasm));
}

async function deploy(name: string, wasmHash: string, args?: Record<string, unknown>) {
  if (!args) {
    // Contracts without a constructor.
    const { hash: txHash, result } = await send(
      admin,
      Operation.createCustomContract({
        address: new Address(admin.publicKey()),
        wasmHash: Buffer.from(wasmHash, "hex"),
        salt: hash(Buffer.from(`corridor ${name} ${Date.now()}`)),
      }),
    );
    record(`deploy ${name}`, txHash);
    return { id: scValToNative(result.returnValue!) as string, wasmHash };
  }
  const tx = await contract.Client.deploy(args, { wasmHash, ...signing(admin) });
  const sent = await tx.signAndSend();
  record(`deploy ${name}`, sent.sendTransactionResponse!.hash);
  return { id: sent.result.options.contractId, wasmHash };
}

async function deployToken({ asset, token, hasToken }: (typeof coins)[number]) {
  const step = `deploy ${asset.getCode()} token contract`;
  if (hasToken) reuse(step);
  else record(step, (await send(admin, Operation.createStellarAssetContract({ asset }))).hash);
  return token;
}

const owner = admin.publicKey();
const guard = await deploy("price_guard", await upload("price_guard"), {
  admin: owner,
  usdc: external.usdc,
});
const router = await deploy("router", await upload("router"), {
  admin: owner,
  usdc: external.usdc,
  guard: guard.id,
  transmitter: external.cctpTransmitter,
});
const adapter = await deploy("dex_adapter_soroswap", await upload("dex_adapter_soroswap"), {
  soroswap: external.soroswapRouter,
});
const feedWasm = await upload("test_price_feed");
const feedA = await deploy("test_price_feed A", feedWasm, { admin: owner });
const feedB = await deploy("test_price_feed B", feedWasm, { admin: owner });
const tPYUSDContract = await deployToken(coins[0]);
const tUSDXContract = await deployToken(coins[1]);

// ---------- oracles ----------

const now = BigInt(Math.floor(Date.now() / 1_000));
const [guardClient, routerClient, feedAClient, feedBClient] = await Promise.all(
  [guard.id, router.id, feedA.id, feedB.id].map((id) => connect(id, admin)),
);
const step = async (name: string, client: contract.Client, method: string, args: object) =>
  record(name, (await call(client, method, args as Record<string, unknown>)).hash);

const testPrice = (symbol: string) => ({ symbol, price: DOLLAR_14, timestamp: now });
await step("set test price PYUSD on feed A", feedAClient, "set_price", testPrice("PYUSD"));
await step("set test price USDX on feed A", feedAClient, "set_price", testPrice("USDX"));
await step("set test price USDX on feed B", feedBClient, "set_price", testPrice("USDX"));

const sep40 = (id: string, symbol: string, maxAge: bigint) => ({
  contract: id,
  id: { tag: "Sep40", values: [symbol] },
  decimals: 14,
  max_age_secs: maxAge,
});
// RedStone rewrites a steady price about once a day.
const redstone = (feedId: string) => ({
  contract: external.redstone,
  id: { tag: "RedStone", values: [feedId] },
  decimals: 8,
  max_age_secs: (DAY * 13n) / 12n,
});
await step("price USDC from Reflector and RedStone", guardClient, "set_feeds", {
  asset: external.usdc,
  feeds: [sep40(external.reflector, "USDC", 900n), redstone("USDC")],
  min_agree: 2,
});
await step("price tPYUSD from RedStone and test feed A", guardClient, "set_feeds", {
  asset: tPYUSDContract,
  feeds: [redstone("PYUSD"), sep40(feedA.id, "PYUSD", 30n * DAY)],
  min_agree: 2,
});
await step("price tUSDX from test feeds A and B", guardClient, "set_feeds", {
  asset: tUSDXContract,
  feeds: [sep40(feedA.id, "USDX", 30n * DAY), sep40(feedB.id, "USDX", 30n * DAY)],
  min_agree: 2,
});

// ---------- pools and allowlist ----------

for (const { asset, token, hasPool } of coins) {
  const code = asset.getCode();
  const addLiquidity = `add ${code}/USDC liquidity on Soroswap`;
  if (hasPool) reuse(addLiquidity);
  else {
    await step(addLiquidity, soroswap, "add_liquidity", {
      token_a: token,
      token_b: external.usdc,
      amount_a_desired: POOL_SIZE * ONE,
      amount_b_desired: POOL_SIZE * ONE,
      amount_a_min: 0n,
      amount_b_min: 0n,
      to: owner,
      deadline: now + DAY,
    });
  }
  await step(`accept ${code} through Soroswap`, routerClient, "set_adapter", {
    asset: token,
    adapter: adapter.id,
  });
}

// ---------- cash-out ----------

const verifier = await deploy("ed25519_verifier", await upload("ed25519_verifier"));
const policy = await deploy("cashout_policy", await upload("cashout_policy"));
const accountWasm = await upload("payee_account");

/**
 * The demo payee's smart account: the payee's key controls it, and the
 * cash-out key can only do what cashout_policy allows.
 */
async function deployPayeeAccount() {
  const sym = (s: string) => xdr.ScVal.scvSymbol(s);
  const field = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(key), val });
  const params = xdr.ScVal.scvMap([
    field("router", new Address(router.id).toScVal()),
    field("usdc", new Address(external.usdc).toScVal()),
    field("web_auth", xdr.ScVal.scvVec([new Address(external.testAnchorWebAuth).toScVal()])),
  ]);
  const { hash: txHash, result } = await send(
    admin,
    Operation.createCustomContract({
      address: new Address(owner),
      wasmHash: Buffer.from(accountWasm, "hex"),
      salt: hash(Buffer.from(`corridor payee ${payee.publicKey()} ${router.id}`)),
      constructorArgs: [
        xdr.ScVal.scvVec([signerScVal(verifier.id, payee)]),
        xdr.ScVal.scvVec([signerScVal(verifier.id, cashout)]),
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: new Address(policy.id).toScVal(), val: params }),
        ]),
      ],
    }),
  );
  record("deploy payee_account for the demo payee", txHash);
  return { id: scValToNative(result.returnValue!) as string, wasmHash: accountWasm };
}
const payeeAccount = await deployPayeeAccount();

saveDeployment({
  network: "testnet",
  contracts: {
    router,
    priceGuard: guard,
    dexAdapterSoroswap: adapter,
    testPriceFeedA: { ...feedA, testOnly: true },
    testPriceFeedB: { ...feedB, testOnly: true },
    ed25519Verifier: verifier,
    cashoutPolicy: policy,
    demoPayeeAccount: payeeAccount,
  },
  coins: {
    tPYUSD: { asset: tPYUSD.toString(), contract: tPYUSDContract, testOnly: true },
    tUSDX: { asset: tUSDX.toString(), contract: tUSDXContract, testOnly: true },
  },
  external,
  transactions,
  attacks: [],
});
console.log("\nWrote deployments.json");

// The bot's real dependencies: the public service, testnet, and each chat's own key.
// main.ts connects them to Telegram; try.ts to the terminal.
import { requestChecks, runChecks } from "@corridor/cli/evidence.ts";
import { external, loadDeployment, rpcUrl, send, submit } from "@corridor/cli/stellar.ts";
import { haveUsdc } from "@corridor/cli/wallets.ts";
import { Corridor, keyProof } from "@corridor/sdk";
import { Asset, Keypair, Operation, rpc, scValToNative } from "@stellar/stellar-sdk";
import QRCode from "qrcode";
import { Bot, type BotDeps, type Signer } from "./bot.ts";
import { Store } from "./store.ts";

export function liveBot(storePath: string, deliver: BotDeps["send"]) {
  const store = new Store(storePath);
  const PUBLIC = "https://corridor-production-c111f86c.up.railway.app";
  const service = (process.env.CORRIDOR_SERVICE_URL ?? PUBLIC).replace(/\/$/, "");
  const site = (process.env.SITE_URL || service).replace(/\/$/, "");
  const deployment = loadDeployment();
  const corridor = new Corridor({ deployment, rpcUrl, serviceUrl: service });
  const network = new rpc.Server(rpcUrl);

  const log = (event: string, fields: Record<string, unknown> = {}) =>
    console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));

  /** Each chat's own testnet key, made and funded with test XLM the first time. */
  /** Wallets being made right now, so that two quick taps make one. */
  const making = new Map<number, Promise<Keypair>>();
  function wallet(chat: number): Promise<Keypair> {
    const saved = store.get(chat).secret;
    if (saved) return Promise.resolve(Keypair.fromSecret(saved));
    let made = making.get(chat);
    if (!made) {
      made = newWallet(chat).finally(() => making.delete(chat));
      making.set(chat, made);
    }
    return made;
  }

  async function newWallet(chat: number): Promise<Keypair> {
    const key = Keypair.random();
    await network.fundAddress(key.publicKey());
    store.update(chat, (r) => {
      r.secret = key.secret();
    });
    log("wallet_created", { chat, wallet: key.publicKey() });
    return key;
  }

  const keyOf = (signer: Signer) => signer as Keypair;

  /** Test money: USDC bought with test XLM, and test coins swapped from it. */
  async function topUp(signer: Signer, coin: string, amount: bigint) {
    const key = keyOf(signer);
    if (coin === "USDC") return haveUsdc(key, amount);
    const { asset, contract } = deployment.coins[coin];
    const held = await corridor.balance(contract, key.publicKey());
    if ((held ?? 0n) >= amount) return;
    if (held === undefined) {
      const [code, issuer] = asset.split(":");
      await send(key, Operation.changeTrust({ asset: new Asset(code, issuer) }));
    }
    // Test coins trade near a dollar: swap a tenth more USDC than the coin missing.
    const usdc = ((amount - (held ?? 0n)) * 11n) / 10n;
    await haveUsdc(key, usdc);
    await submit(await corridor.swap(key.publicKey(), external.usdc, contract, usdc), key);
  }

  let rates: { at: number; value: { source: string; rates: Record<string, number> } } | undefined;
  const CURRENCIES = ["NGN", "KES", "GHS", "ZAR", "UGX", "EUR", "GBP", "INR", "PHP", "MXN", "BRL"];

  /** Reference rates, fetched at most once an hour. Not a quote: anchors set their own. */
  async function referenceRates() {
    if (rates && Date.now() - rates.at < 3_600_000) return rates.value;
    const response = await fetch("https://open.er-api.com/v6/latest/USD", {
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json()) as { result: string; rates: Record<string, number> };
    if (body.result !== "success") throw new Error("no reference rates");
    const value = {
      source: "exchangerate-api.com",
      rates: Object.fromEntries(
        CURRENCIES.flatMap((c) => (body.rates[c] ? [[c, body.rates[c]]] : [])),
      ),
    };
    rates = { at: Date.now(), value };
    return value;
  }

  const bot = new Bot({
    corridor,
    usdc: external.usdc,
    coins: Object.fromEntries(
      Object.entries(deployment.coins).map(([name, c]) => [name, c.contract]),
    ),
    attacks: (deployment as unknown as { attacks: [] }).attacks ?? [],
    store,
    site,
    wallet,
    submit: async (tx, signer) => {
      const { hash, result } = await submit(tx, keyOf(signer));
      if (result.status !== "SUCCESS") throw new Error(`transaction ${hash} failed`);
      return { hash, value: result.returnValue && scValToNative(result.returnValue) };
    },
    topUp,
    rates: referenceRates,
    qr: (text) => QRCode.toBuffer(text, { width: 480, margin: 2 }),
    payeeForm: async (chat, id) => {
      const secret = store.get(chat).secret;
      if (!secret) return undefined;
      return (await corridor.payeeForm(id, keyProof(id, Keypair.fromSecret(secret)))).form;
    },
    verify: async (id) => runChecks(requestChecks(deployment, corridor, id)),
    send: deliver,
  });
  return { bot, service, site, log };
}

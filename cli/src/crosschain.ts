// Pays two Corridor requests from another chain and records both in
// deployments.json. The first settles. The second request is cancelled while
// the money is in transit, so the payer gets it back on Stellar.
//
//   node src/crosschain.ts [arc|base|ethereum]
import { burnForRequest, sources } from "@corridor/sdk/cctp";
import { createWalletClient, http } from "viem";
import { chainClient, sourceArg } from "./cctp.ts";
import { ensureFunds } from "./fund.ts";
import { finishBurn } from "./relay.ts";
import {
  call,
  connect,
  createRequest,
  evmAccount,
  explorer,
  external,
  hex,
  loadDeployment,
  ONE,
  read,
  updateDeployment,
} from "./stellar.ts";
import { wallets } from "./wallets.ts";

const name = sourceArg();
const source = sources[name];
await ensureFunds(name);
const client = chainClient(name);
const wallet = createWalletClient({
  account: evmAccount(),
  chain: source.chain,
  transport: http(client.transport.url),
});
const d = loadDeployment();
const routerId = d.contracts.router.id;
// Each chain has its own accounts, so runs for two chains can overlap.
const keys = await wallets("admin", `${name}Payee`, `${name}Payer`, `${name}Relayer`);
const [admin, payee, payer, relayer] = Object.values(keys);
const [asPayee, asRelayer, usdc] = await Promise.all([
  connect(routerId, payee),
  connect(routerId, relayer),
  connect(external.usdc, payer),
]);
const balance = (id: string) => read<bigint>(usdc, "balance", { id });
const asked = ONE;

async function pay(cancelInTransit: boolean) {
  const { value: requestId } = await createRequest(asPayee, payee, admin.publicKey(), asked);
  const before = await Promise.all([payee, payer].map((k) => balance(k.publicKey())));
  const started = Date.now();
  const burn = await burnForRequest(
    source,
    wallet,
    { router: routerId, requestId, required: asked, refundTo: payer.publicKey() },
    client,
  );
  console.log(
    `Burned on ${source.chain.name}: ${source.chain.blockExplorers.default.url}/tx/${burn}`,
  );
  if (cancelInTransit) await call(asPayee, "cancel", { id: requestId });

  const { outcome, hash } = await finishBurn(asRelayer, name, burn);
  const seconds = Math.round((Date.now() - started) / 1_000);
  const after = await Promise.all([payee, payer].map((k) => balance(k.publicKey())));
  const [toPayee, toPayer] = after.map((b, i) => b - before[i]);
  const stuck = await balance(routerId);
  console.log(`  ${outcome} after ${seconds}s: payee +${toPayee}, payer +${toPayer}`);
  if (
    !hash ||
    stuck !== 0n ||
    outcome !== (cancelInTransit ? "refunded" : "settled") ||
    toPayee !== (cancelInTransit ? 0n : asked) ||
    (cancelInTransit && toPayer < asked)
  ) {
    throw new Error(`unexpected result, router holds ${stuck}`);
  }
  console.log(`  ${explorer(hash)}`);

  updateDeployment((latest) => {
    const others = (latest.cctp ?? []).filter((p) => p.source !== name || p.outcome !== outcome);
    const result = { source: name, outcome, request: hex(requestId), burn, relay: hash };
    latest.cctp = [...others, result];
  });
}

await pay(false);
await pay(true);

// Pays two requests on Stellar, in USDC and in another dollar coin, and records
// them in deployments.json.
import { alignPool } from "./pools.ts";
import {
  ONE,
  call,
  connect,
  createRequest,
  explorer,
  external,
  hex,
  loadDeployment,
  read,
  updateDeployment,
} from "./stellar.ts";
import { wallets } from "./wallets.ts";

interface Receipt {
  usdc_out: bigint;
  refund: bigint;
}

const d = loadDeployment();
const { admin, payPayee: payee, payer } = await wallets("admin", "payPayee", "payer");
const [asPayee, asPayer, usdc] = await Promise.all([
  connect(d.contracts.router.id, payee),
  connect(d.contracts.router.id, payer),
  connect(external.usdc, payer),
]);
const balance = (id: string) => read<bigint>(usdc, "balance", { id });

const asked = 10n * ONE;
for (const [coin, asset, amount] of [
  ["USDC", external.usdc, (105n * ONE) / 10n],
  ["tPYUSD", d.coins.tPYUSD.contract, (102n * ONE) / 10n],
] as const) {
  if (asset !== external.usdc) await alignPool(admin, asset, amount);
  const before = await balance(payee.publicKey());
  const request = await createRequest(asPayee, payee, admin.publicKey(), asked);
  const paid = await call<Receipt>(asPayer, "pay", {
    payer: payer.publicKey(),
    id: request.value,
    asset,
    amount_in: amount,
    min_usdc: asked,
  });
  const landed = (await balance(payee.publicKey())) - before;
  const stuck = await balance(d.contracts.router.id);
  if (landed !== asked || stuck !== 0n) {
    throw new Error(`${coin}: payee got ${landed}, router kept ${stuck}`);
  }
  console.log(`Paid with ${coin}: ${amount} in, payee got ${landed}, ${paid.value.refund} back`);
  console.log(`  request ${hex(request.value)}\n  ${explorer(paid.hash)}`);
  updateDeployment((latest) => {
    latest.transactions = latest.transactions.filter((t) => !t.step.endsWith(`in ${coin}`));
    latest.transactions.push(
      { step: `create request paid in ${coin}`, hash: request.hash },
      { step: `pay request in ${coin}`, hash: paid.hash },
    );
  });
}

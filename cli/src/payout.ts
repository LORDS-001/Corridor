// Live cash-out demo for the demo payee's smart account, recorded in
// deployments.json:
//   landed  a request priced from a firm anchor quote is paid and cashed out;
//   held    the locked quote expires before cash-out and the new quote lands
//           below the floor, so the payee keeps the USDC;
//   passkey a payee with only a passkey is paid and cashed out the same way.
//
// The test anchor's rate never moves, so "held" stages the drop: its floor is
// one cent above what the anchor pays for the amount.

import { RULE } from "@corridor/sdk/account";
import type { Keypair } from "@stellar/stellar-sdk";
import { firmQuote, signIn, withdrawal } from "./anchor.ts";
import {
  type Cashout,
  type CashoutJob,
  cashOut,
  cents,
  demoCashout,
  quoteHash,
  quotes,
  statusOf,
  usdcString,
} from "./cashout.ts";
import { passkeyRequest } from "./passkey.ts";
import {
  call,
  callAsAccount,
  connect,
  explorer,
  external,
  hex,
  loadDeployment,
  ONE,
  read,
  updateDeployment,
} from "./stellar.ts";
import { wallets } from "./wallets.ts";

const ASKED = 10n * ONE; // the test anchor withdraws at most 10 USDC

/**
 * Creates a request from a firm quote, signed by the payee's own key: the
 * quote service's "prepare" step. The floor defaults to 1% below the quote.
 */
export async function quotedRequest(
  c: Cashout,
  owner: Keypair,
  options: { floorAboveQuote?: boolean; quoteSeconds?: number } = {},
) {
  const payee = { ...c.signer, key: owner, rule: RULE.owner };
  // Signed in as the service would be, so that the withdrawal later uses the same session.
  const quote = await firmQuote(await signIn(c.signer), { sell_amount: usdcString(ASKED) });
  const target = cents(quote.buy_amount);
  const floor = options.floorAboveQuote ? target + 1n : (target * 99n) / 100n;
  const now = Math.floor(Date.now() / 1_000);
  const quoteExpires = Math.min(
    Math.floor(Date.parse(quote.expires_at) / 1_000),
    now + (options.quoteSeconds ?? 3_600),
  );
  const { value: id, hash } = await callAsAccount<Uint8Array>(
    c.router,
    "create_request",
    {
      payee: c.signer.account,
      input: {
        fiat_code: "USD",
        fiat_amount: options.floorAboveQuote ? floor : target,
        fiat_floor: floor,
        usdc_required: ASKED,
        anchor: external.testAnchorAccount,
        quote_hash: quoteHash(quote),
        quote_expires: BigInt(quoteExpires),
        request_expires: BigInt(now + 86_400),
        max_slippage_bps: 100,
      },
    },
    payee,
    owner,
  );
  quotes.put(hex(quoteHash(quote)), { quote, created_at: new Date().toISOString() });
  return { id, hash, quote, floor };
}

export async function payInUsdc(routerId: string, payer: Keypair, id: Uint8Array) {
  const router = await connect(routerId, payer);
  return call(router, "pay", {
    payer: payer.publicKey(),
    id,
    asset: external.usdc,
    amount_in: ASKED,
    min_usdc: ASKED,
  });
}

if (import.meta.main) {
  const d = loadDeployment();
  const { payee, payoutPayer: payer } = await wallets("payee", "payoutPayer");
  const c = await demoCashout();
  const balance = (id: string) => read<bigint>(c.usdc, "balance", { id });
  const record = (outcome: string, entry: Record<string, string | undefined>) => {
    updateDeployment((latest) => {
      const others = (latest.cashouts ?? []).filter((x) => x.outcome !== outcome);
      latest.cashouts = [...others, { outcome, ...entry } as (typeof others)[number]];
    });
  };

  // Landed.
  const landed = await quotedRequest(c, payee);
  console.log(
    `Request ${hex(landed.id)}: quote ${landed.quote.buy_amount} USD, floor ${landed.floor}c`,
  );
  const paid = await payInUsdc(d.contracts.router.id, payer, landed.id);
  const before = await balance(c.signer.account);
  const started = Date.now();
  const job: CashoutJob = await cashOut(hex(landed.id), c);
  const seconds = Math.round((Date.now() - started) / 1_000);
  const token = await signIn(c.signer);
  const anchorTx = await withdrawal(token, job.withdrawal!);
  const spent = before - (await balance(c.signer.account));
  if (job.state !== "completed" || spent !== ASKED) {
    throw new Error(`cash-out ended ${job.state} after sending ${spent}`);
  }
  console.log(
    `  cashed out in ${seconds}s: anchor paid ${anchorTx.amount_out} USD (quoted ${landed.quote.buy_amount})`,
  );
  for (const h of [paid.hash, job.payment!, job.recorded!]) console.log(`  ${explorer(h)}`);
  record("landed", {
    request: hex(landed.id),
    created: landed.hash,
    paid: paid.hash,
    quote_id: landed.quote.id,
    quoted: landed.quote.buy_amount,
    anchor_paid: anchorTx.amount_out,
    anchor_transaction: job.withdrawal,
    payout: job.payment,
    recorded: job.recorded,
  });

  // Held. A quote with under a minute left counts as expired, so this one is
  // re-quoted right away.
  const held = await quotedRequest(c, payee, { floorAboveQuote: true, quoteSeconds: 20 });
  const heldPaid = await payInUsdc(d.contracts.router.id, payer, held.id);
  const before2 = await balance(c.signer.account);
  const heldJob = await cashOut(hex(held.id), c);
  const kept = (await balance(c.signer.account)) === before2;
  const req = await read<{ status: number }>(c.router, "get_request", { id: held.id });
  if (heldJob.state !== "held" || !kept || statusOf(req) !== "Held") {
    throw new Error(`expected a hold, got ${heldJob.state} / ${statusOf(req)}`);
  }
  console.log(`Request ${hex(held.id)}: held, the payee keeps ${usdcString(ASKED)} USDC`);
  console.log(`  ${explorer(heldJob.held!)}`);
  record("held", {
    request: hex(held.id),
    created: held.hash,
    paid: heldPaid.hash,
    floor_cents: held.floor.toString(),
    requoted: heldJob.quote?.buy_amount,
    held: heldJob.held,
  });

  // Passkey.
  const { id, cashout, ...made } = await passkeyRequest(ASKED);
  const passkeyPaid = await payInUsdc(d.contracts.router.id, payer, id);
  const passkeyJob = await cashOut(made.request, cashout);
  if (passkeyJob.state !== "completed") throw new Error(`cash-out ended ${passkeyJob.state}`);
  console.log(`Request ${made.request}: made with a passkey, paid and cashed out`);
  console.log(`  ${explorer(passkeyJob.payment!)}`);
  record("passkey", {
    ...made,
    paid: passkeyPaid.hash,
    anchor_paid: passkeyJob.landed,
    anchor_transaction: passkeyJob.withdrawal,
    payout: passkeyJob.payment,
    recorded: passkeyJob.recorded,
  });
}

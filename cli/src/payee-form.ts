// Live: a payout the way a real anchor does it, on SDF's test anchor.
//   - Corridor signs in with SEP-10, as the cash-out key with a memo for the
//     payee, instead of SEP-45: what an anchor without SEP-45 needs.
//   - The payout stops until the payee fills in the anchor's own form (KYC
//     and bank details). Here this script plays the payee and fills in the
//     test anchor's form with test details; the payout then goes on by itself.
// Recorded in deployments.json as the "payee_form" payout, which verify checks.
//
//   node src/payee-form.ts
import { setTimeout as sleep } from "node:timers/promises";
import { fillTestForm, memoFor, TEST_ANCHOR } from "./anchor.ts";
import { type CashoutJob, cashOut, demoCashout } from "./cashout.ts";
import { payInUsdc, quotedRequest } from "./payout.ts";
import { explorer, hex, loadDeployment, updateDeployment } from "./stellar.ts";
import { wallets } from "./wallets.ts";

process.env.CASHOUT_SIGN_IN = "sep10";
process.env.CASHOUT_FORM = "payee";

const d = loadDeployment();
const { payee, payoutPayer: payer } = await wallets("payee", "payoutPayer");
const c = await demoCashout();
const memo = memoFor(c.signer.account);

const made = await quotedRequest(c, payee);
const id = hex(made.id);
console.log(`Request ${id}: quote ${made.quote.buy_amount} USD`);
const paid = await payInUsdc(d.contracts.router.id, payer, made.id);
console.log(`  paid ${explorer(paid.hash)}`);

let job: CashoutJob = await cashOut(id, c);
if (job.state !== "needs_payee" || !job.form) throw new Error(`expected to wait, got ${job.state}`);
console.log(`  signed in with SEP-10 as ${c.feePayer.publicKey()}, memo ${memo}`);
console.log(`  withdrawal ${job.withdrawal} waits for the payee's form`);

// Still waiting: asking again changes nothing until the payee is done.
job = await cashOut(id, c);
if (job.state !== "needs_payee") throw new Error(`moved on without the payee: ${job.state}`);

// The payee fills in the form.
await fillTestForm(TEST_ANCHOR, job.form!, made.quote.sell_amount);
console.log("  the payee filled in the form");

const deadline = Date.now() + 5 * 60_000;
while (job.state !== "completed") {
  if (Date.now() > deadline) throw new Error(`stuck at ${job.state}`);
  await sleep(3_000);
  job = await cashOut(id, c);
}
console.log(`  cashed out: anchor paid ${job.landed} USD`);
for (const h of [job.payment!, job.recorded!]) console.log(`  ${explorer(h)}`);

updateDeployment((latest) => {
  const others = (latest.cashouts ?? []).filter((x) => x.outcome !== "payee_form");
  latest.cashouts = [
    ...others,
    {
      outcome: "payee_form",
      request: id,
      created: made.hash,
      paid: paid.hash,
      sign_in: "SEP-10",
      memo,
      quote_id: made.quote.id,
      quoted: made.quote.buy_amount,
      anchor_paid: job.landed!,
      anchor_transaction: job.withdrawal!,
      payout: job.payment!,
      recorded: job.recorded!,
    },
  ];
});

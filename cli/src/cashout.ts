// Cash-out: pays a paid request out through the anchor, or holds it.
//
// After a request is paid, the payee's USDC sits in the payee's smart account.
// The cash-out key, limited by cashout_policy, then:
//   1. uses the quote locked at creation, or gets a new firm quote if it expired;
//   2. holds the USDC (mark_held) if the quote lands below the payee's floor;
//   3. otherwise starts a SEP-24 withdrawal, pays the anchor from the smart
//      account and records the payout (mark_cashed_out).
// Each step is saved, so running it again resumes instead of paying twice.
//
//   node src/cashout.ts <request id>
import { existsSync, readFileSync } from "node:fs";
import { type AccountSigner, RULE } from "@corridor/sdk/account";
import { Address, hash, type Keypair, nativeToScVal, StrKey } from "@stellar/stellar-sdk";
import { fillTestForm, firmQuote, type Quote, signIn, startWithdrawal, waitFor } from "./anchor.ts";
import { writeJson } from "./json-file.ts";
import {
  accounts,
  type Client,
  call,
  callAsAccount,
  connect,
  explorer,
  external,
  hex,
  loadDeployment,
  ONE,
  read,
  root,
} from "./stellar.ts";

// ---------- amounts ----------

/** A decimal string as an integer with `decimals` places, rounded down. */
export function toUnits(value: string, decimals: number): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(decimals, "0").slice(0, decimals));
}

export const usdcString = (units: bigint) =>
  `${units / ONE}.${(units % ONE).toString().padStart(7, "0")}`.replace(/\.?0+$/, "");

/** Fiat amounts are stored on-chain in cents. */
export const cents = (amount: string) => toUnits(amount, 2);

export const quoteHash = (quote: Quote) => hash(Buffer.from(quote.id));

// ---------- records ----------

/** A firm quote, stored under the hash that the request keeps on-chain. */
export interface QuoteRecord {
  quote: Quote;
  created_at: string;
}

export interface CashoutJob {
  request: string;
  state: "held" | "withdrawing" | "paid_anchor" | "completed";
  quote?: Quote;
  withdrawal?: string;
  payment?: string;
  recorded?: string;
  /** Fiat the anchor paid out, as a decimal string. */
  landed?: string;
  held?: string;
  attempts: number;
  last_error?: string;
}

/** Where records live. The service keeps its own, apart from the scripts'. */
export const storeDir = process.env.CORRIDOR_STORE ?? `${root}.corridor`;

/**
 * Records kept in one JSON file. A damaged file stops the process, so that
 * nothing is lost by accident, unless the records are `disposable`: ones the
 * process can rebuild, which it then starts over.
 */
export function store<T>(file: string, { disposable = false } = {}) {
  const path = `${storeDir}/${file}`;
  const all = (): Record<string, T> => {
    if (!existsSync(path)) return {};
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      if (!disposable) throw new Error(`${path} is damaged: ${e}`);
      console.error(`${path} is damaged, so it starts over: ${e}`);
      return {};
    }
  };
  return {
    all,
    get: (id: string): T | undefined => all()[id],
    put: (id: string, value: T) => writeJson(path, { ...all(), [id]: value }),
  };
}
export const quotes = store<QuoteRecord>("quotes.json");
export const jobs = store<CashoutJob>("cashouts.json");

// ---------- the job ----------

interface Request {
  payee: string;
  usdc_required: bigint;
  fiat_floor: bigint;
  anchor: string;
  quote_hash: Uint8Array;
  quote_expires: bigint;
  status: number;
}

export interface Cashout {
  router: Client;
  usdc: Client;
  policy: Client;
  signer: AccountSigner;
  feePayer: Keypair;
}

/** The router's `Status`, a u32 enum. */
export const STATUS = ["Open", "Paid", "CashedOut", "Held", "Expired", "Cancelled"] as const;
export const statusOf = (r: { status: number }) => STATUS[r.status] ?? `status ${r.status}`;

/** A muxed address: how a contract account adds an anchor's memo ID. */
export const muxed = (account: string, memoId: string) => {
  const id = Buffer.alloc(8);
  id.writeBigUInt64BE(BigInt(memoId));
  return StrKey.encodeMed25519PublicKey(
    Buffer.concat([StrKey.decodeEd25519PublicKey(account), id]),
  );
};

/** The guarantee: a quote may only be used if it lands the payee's floor. */
export const meetsFloor = (quote: Pick<Quote, "buy_amount">, floor: bigint) =>
  cents(quote.buy_amount) >= floor;

/** The quote to cash out with: the locked one while valid, else a new one. */
async function currentQuote(token: string, req: Request) {
  const locked = quotes.get(hex(req.quote_hash))?.quote;
  const now = Date.now();
  const stillLocked =
    locked &&
    Number(req.quote_expires) * 1_000 > now + 60_000 &&
    Date.parse(locked.expires_at) > now + 60_000;
  if (stillLocked) return { quote: locked, requoted: false };
  return {
    quote: await firmQuote(token, { sell_amount: usdcString(req.usdc_required) }),
    requoted: true,
  };
}

export async function cashOut(id: string, c: Cashout): Promise<CashoutJob> {
  const requestId = Buffer.from(id, "hex");
  const req = await read<Request>(c.router, "get_request", { id: requestId });
  if (req.payee !== c.signer.account) throw new Error(`${id} is not paid to ${c.signer.account}`);
  const job: CashoutJob = jobs.get(id) ?? { request: id, state: "withdrawing", attempts: 0 };
  const save = () => jobs.put(id, job);
  const as = <T>(client: Client, method: string, args: Parameters<typeof callAsAccount>[2]) =>
    callAsAccount<T>(client, method, args, c.signer, c.feePayer);

  try {
    job.attempts += 1;
    const status = statusOf(req);
    if (status === "CashedOut") return { ...job, state: "completed" };
    if (status !== "Paid" && status !== "Held") throw new Error(`${id} is ${status}, not paid`);
    const token = await signIn(c.signer);

    if (!job.withdrawal) {
      const { quote, requoted } = await currentQuote(token, req);
      job.quote = quote;
      if (!meetsFloor(quote, req.fiat_floor)) {
        if (status === "Paid") job.held = (await as(c.router, "mark_held", { id: requestId })).hash;
        job.state = "held";
        console.log(
          `${id}: ${requoted ? "re-quote" : "quote"} lands ${quote.buy_amount}, below the floor; held`,
        );
        return job;
      }
      await call(c.policy, "arm", { account: c.signer.account, request_id: requestId });
      const started = await startWithdrawal(token, c.signer.account, quote);
      await fillTestForm(started.url, quote.sell_amount);
      job.withdrawal = started.id;
      save();
    }

    if (!job.payment) {
      const w = await waitFor(token, job.withdrawal, ["pending_user_transfer_start"]);
      if (w.withdraw_memo_type !== "id" || !w.withdraw_memo || !w.withdraw_anchor_account) {
        throw new Error(`withdrawal ${job.withdrawal} gave no memo ID to pay with`);
      }
      // The SAC takes a muxed `to`, but its published spec says Address, so
      // the arguments are built by hand.
      const paid = await as(c.usdc, "transfer", [
        new Address(c.signer.account).toScVal(),
        new Address(muxed(w.withdraw_anchor_account, w.withdraw_memo)).toScVal(),
        nativeToScVal(toUnits(w.amount_in ?? "0", 7), { type: "i128" }),
      ]);
      job.payment = paid.hash;
      job.state = "paid_anchor";
      save();
    }

    job.landed = (await waitFor(token, job.withdrawal, ["completed"])).amount_out;
    if (!job.recorded) {
      const marked = await as(c.router, "mark_cashed_out", {
        id: requestId,
        anchor_tx: Buffer.from(job.payment, "hex"),
      });
      job.recorded = marked.hash;
    }
    job.state = "completed";
    delete job.last_error;
    return job;
  } catch (e) {
    job.last_error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    save();
  }
}

/** Connects the cash-out key for a payee's smart account. */
export async function connectCashout(account: string): Promise<Cashout> {
  const d = loadDeployment();
  const { cashout } = await accounts("cashout");
  const [router, usdc, policy] = await Promise.all(
    [d.contracts.router.id, external.usdc, d.contracts.cashoutPolicy.id].map((cid) =>
      connect(cid, cashout),
    ),
  );
  const signer: AccountSigner = {
    account,
    verifier: d.contracts.ed25519Verifier.id,
    key: cashout,
    rule: RULE.cashout,
  };
  return { router, usdc, policy, signer, feePayer: cashout };
}
export const demoCashout = () => connectCashout(loadDeployment().contracts.demoPayeeAccount.id);

if (import.meta.main) {
  const id = process.argv[2];
  if (!id) throw new Error("usage: node src/cashout.ts <request id>");
  const job = await cashOut(id, await demoCashout());
  console.log(`${id}: ${job.state}`);
  for (const h of [job.held, job.payment, job.recorded]) if (h) console.log(`  ${explorer(h)}`);
}

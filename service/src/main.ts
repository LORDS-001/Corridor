// Corridor's service: anchor quotes, automatic payouts and the CCTP relayer.
//
// It holds one sensitive key, the cash-out key. On-chain, cashout_policy lets
// that key send a paid request's USDC to the anchor the payee chose and
// nothing else, so taking over this service cannot redirect money.
import "./env.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  type Quote as AnchorQuote,
  fiatOf,
  firmQuote,
  payoutAnchor,
  type Session,
  signIn,
} from "@corridor/cli/anchor.ts";
import { ANCHORS, anchorDirectory, rank, unsuitable } from "@corridor/cli/anchors.ts";
import {
  cashOut,
  cents,
  connectCashout,
  jobs,
  quoteHash,
  quotes,
  store,
  storeDir,
  toUnits,
} from "@corridor/cli/cashout.ts";
import { isReadOnly } from "@corridor/cli/json-file.ts";
import { Relayer } from "@corridor/cli/relay.ts";
import {
  accounts,
  call,
  connect,
  external,
  hex,
  loadDeployment,
  read,
  rpcUrl,
  send,
} from "@corridor/cli/stellar.ts";
import {
  type AnchorOffer,
  Corridor,
  fromHex,
  type PaymentRequest,
  type Progress,
  type Quote,
} from "@corridor/sdk";
import { isSource, type SourceName, sources } from "@corridor/sdk/cctp";
import { Asset, type Keypair, Operation, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import { files } from "./files.ts";
import { provenAccount } from "./form.ts";
import { BadRequest, type Call, type Route, serve } from "./http.ts";
import { limiter } from "./limit.ts";
import { Payouts } from "./payouts.ts";
import { Sponsor } from "./sponsor.ts";
import { NETWORK, X402, type X402Job } from "./x402.ts";

const PORT = Number(process.env.PORT ?? 8787);
/** Currencies the payout anchor lands, CASHOUT_FIAT overrides, comma separated. */
const FIAT = (process.env.CASHOUT_FIAT ?? "USD").split(",").map((f) => f.trim());

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));

const corridor = new Corridor({ deployment: loadDeployment(), rpcUrl });
const { server } = corridor.network;
const {
  relayer: relayerKey,
  cashout: cashoutKey,
  sponsor: sponsorKey,
  x402Intake: intakeKey,
  x402Fees: feesKey,
} = await accounts("relayer", "cashout", "sponsor", "x402Intake", "x402Fees");
const sponsor = new Sponsor(corridor, sponsorKey, cashoutKey.publicKey());

// ---------- input checks ----------

const requestId = ({ params: [id] }: Call) => id.toLowerCase();

function hexBytes(body: Call["body"], field: string): Uint8Array {
  const value = body[field];
  if (typeof value !== "string" || !/^([0-9a-f]{2})+$/.test(value)) {
    throw new BadRequest(`\`${field}\` must be lowercase hex`);
  }
  return fromHex(value);
}

async function knownRequest(call: Call): Promise<PaymentRequest> {
  const request = await corridor.request(requestId(call));
  if (!request) throw new BadRequest("There is no such request", 404);
  return request;
}

// ---------- quotes ----------

/** Anchor sessions, so that each quote does not sign in again. */
const sessions = new Map<string, { session: Session; until: number }>();
async function session(account: string): Promise<Session> {
  const open = sessions.get(account);
  if (open && open.until > Date.now()) return open.session;
  const fresh = await signIn((await connectCashout(account)).signer, anchor);
  sessions.set(account, { session: fresh, until: Date.now() + 10 * 60_000 });
  return fresh;
}

const directory = anchorDirectory();

/** The anchor payouts go through: CASHOUT_ANCHOR, or SDF's test anchor. */
const anchor = await payoutAnchor();
const simulated = !!anchor.testForm;
const anchorInfo = { name: anchor.home, account: anchor.account, simulated };

/** Why each other anchor cannot be used. */
const otherAnchors = (fiat: string): Promise<AnchorOffer[]> =>
  Promise.all(
    ANCHORS.filter((home) => home !== anchor.home).map(async (home) => {
      const found = await directory(home);
      const reason = typeof found === "string" ? found : unsuitable(home, found, fiat);
      return {
        anchor: home,
        unavailable:
          reason ?? `payouts go through one anchor at a time; CASHOUT_ANCHOR=${home} would use it`,
      };
    }),
  );

async function quote({ query }: Call): Promise<Quote> {
  const account = query.get("account") ?? "";
  const fiat = query.get("fiat") ?? "";
  const amount = query.get("amount") ?? "";
  if (!StrKey.isValidContract(account)) throw new BadRequest("`account` must be a payout account");
  if (!FIAT.includes(fiat)) throw new BadRequest(`\`fiat\` must be one of ${FIAT.join(", ")}`);
  if (!/^[1-9]\d{0,9}$/.test(amount)) throw new BadRequest("`amount` must be in whole cents");

  const target = (Number(amount) / 100).toFixed(2);
  const [firm, others]: [AnchorQuote, AnchorOffer[]] = await Promise.all([
    session(account).then((token) => firmQuote(token, { buy_amount: target }, fiat)),
    otherAnchors(fiat),
  ]);
  const usdc = toUnits(firm.sell_amount, 7);
  const { min, max } = anchor.limits;
  if (usdc < min * 10_000_000n || usdc > max * 10_000_000n) {
    throw new BadRequest(
      `${anchor.home} pays out between ${min} and ${max} USDC at a time. ` +
        `Landing ${target} ${fiat} takes ${firm.sell_amount} USDC.`,
    );
  }
  const hash = hex(quoteHash(firm));
  quotes.put(hash, { quote: firm, created_at: new Date().toISOString() });
  return {
    id: firm.id,
    hash,
    anchor: anchorInfo,
    fiat,
    fiatAmount: Number(cents(firm.buy_amount)),
    usdc: usdc.toString(),
    fee: firm.fee.total,
    rate: Number(firm.buy_amount) / Number(firm.sell_amount),
    expiresAt: firm.expires_at,
    compared: rank([
      { anchor: anchor.home, usdc: usdc.toString(), fee: firm.fee.total },
      ...others,
    ]),
  };
}

/** Builds `create_request` for clients that do not use the SDK. */
async function prepare({ body }: Call) {
  const { wallet, quote_hash: quoteKey, floor, expires } = body;
  if (typeof wallet !== "string" || !StrKey.isValidEd25519PublicKey(wallet)) {
    throw new BadRequest("`wallet` must be a Stellar account");
  }
  const locked = typeof quoteKey === "string" ? quotes.get(quoteKey)?.quote : undefined;
  if (!locked) throw new BadRequest("`quote_hash` must be from GET /v1/quotes");
  const until = new Date(String(expires));
  if (Number.isNaN(until.getTime())) throw new BadRequest("`expires` must be a date");
  const target = Number(cents(locked.buy_amount));
  if (!Number.isInteger(floor) || Number(floor) < 1 || Number(floor) > target) {
    throw new BadRequest("`floor` must be in cents and at most the quoted amount");
  }
  const tx = await corridor.createRequest(wallet, {
    quote: {
      id: locked.id,
      hash: quoteKey as string,
      anchor: anchorInfo,
      fiat: fiatOf(locked),
      fiatAmount: target,
      usdc: toUnits(locked.sell_amount, 7).toString(),
      fee: locked.fee.total,
      rate: 0,
      expiresAt: locked.expires_at,
    },
    floor: BigInt(floor as number),
    expires: until,
  });
  return { xdr: tx.toXDR(), network_passphrase: corridor.network.passphrase };
}

// ---------- payouts ----------

/**
 * The anchor's form, for the payee alone: it signs the payee in at the anchor.
 * The payee's wallet key or passkey signs the request ID and the time.
 */
async function payeeForm(call: Call) {
  const request = await knownRequest(call);
  const account = await provenAccount(request.id, call.body, {
    payoutAccount: (wallet) => corridor.payoutAccount(wallet),
    passkeyOf: (owner) => corridor.passkeyOf(owner),
  });
  if (account !== request.payee) {
    throw new BadRequest("Only the payee can open the anchor's form", 403);
  }
  const job = jobs.get(request.id);
  if (job?.state !== "needs_payee" || !job.form) {
    throw new BadRequest("The payout is not waiting for the payee", 409);
  }
  return { form: job.form, anchor: job.anchor };
}

const payouts = new Payouts({
  cashOut: async (id) => {
    const request = await corridor.request(id);
    if (!request) throw new Error("the request is not on the ledger");
    return cashOut(id, await connectCashout(request.payee));
  },
  jobs,
  log,
  sleep,
});

/** Pays out every request that was quoted here, as soon as it is paid. */
async function watchPayments(): Promise<never> {
  // Where to read on from. Lost, it restarts at the newest ledger; replaying an
  // event is harmless, because a request is paid out once.
  const saved = store<{ cursor: string }>("events.json", { disposable: true });
  let savedAt = 0;
  const paid = xdr.ScVal.scvSymbol("paid").toXDR("base64");
  const filters = [
    { type: "contract" as const, contractIds: [corridor.router], topics: [[paid, "**"]] },
  ];
  let cursor = saved.get(corridor.router)?.cursor;
  for (;;) {
    try {
      const page = await server.getEvents(
        cursor
          ? { cursor, filters, limit: 100 }
          : { startLedger: (await server.getLatestLedger()).sequence, filters, limit: 100 },
      );
      for (const event of page.events) {
        const id = hex(scValToNative(event.topic[1]) as Uint8Array);
        const request = await corridor.request(id);
        if (request && quotes.get(request.quoteHash)) void payouts.start(id);
      }
      if (page.cursor !== cursor) {
        cursor = page.cursor;
        // The cursor moves with every ledger: save it once a minute, or when it matters.
        if (page.events.length > 0 || Date.now() - savedAt > 60_000) {
          saved.put(corridor.router, { cursor });
          savedAt = Date.now();
        }
      }
    } catch (e) {
      log("watch_failed", { error: String(e) });
      // A restart mounts the disk again. Running on would save nothing.
      if (isReadOnly(e)) process.exit(1);
      // The saved cursor can fall out of the RPC server's history.
      if (/cursor|startLedger|range/i.test(String(e))) cursor = undefined;
    }
    await sleep(3_000);
  }
}

// ---------- payments from other chains ----------

const burns = store<NonNullable<Progress["burn"]>>("burns.json");
const relayer = new Relayer(
  await connect(corridor.router, relayerKey),
  Object.keys(sources) as SourceName[],
  `${storeDir}/relayer.json`,
  {
    found: ({ source, burnTx, request }) => {
      if (!burns.get(request)) burns.put(request, { source, hash: burnTx });
    },
    relayed: ({ source, burnTx, request }, { outcome, hash }) => {
      const known = burns.get(request);
      // A second burn for a paid request is refunded. Keep the one that paid.
      if (known && known.hash !== burnTx && known.outcome === "settled") return;
      burns.put(request, { ...known, source, hash: burnTx, outcome, relay: hash ?? known?.relay });
      log("relayed", { request, source, burn: burnTx, outcome, hash });
    },
  },
);

async function reportBurn(call: Call): Promise<Progress> {
  const id = requestId(call);
  const { source, hash } = call.body;
  if (typeof source !== "string" || !isSource(source)) throw new BadRequest("Unknown `source`");
  if (typeof hash !== "string" || !/^0x[0-9a-f]{64}$/i.test(hash)) {
    throw new BadRequest("`hash` must be a transaction hash");
  }
  await knownRequest(call);
  // Only a hint: the relayer reads the message itself from Circle.
  relayer.add(source, hash);
  if (!burns.get(id)) burns.put(id, { source, hash });
  return progress(id);
}

const progress = (id: string): Progress => ({
  burn: burns.get(id),
  cashout: payouts.progress(id),
});

// ---------- x402 ----------

/** Lets `key` hold USDC. */
async function trustUsdc(key: Keypair) {
  const usdc = await connect(external.usdc, key);
  const held = await read(usdc, "balance", { id: key.publicKey() }).catch(() => undefined);
  if (held === undefined) {
    await send(key, Operation.changeTrust({ asset: new Asset("USDC", external.usdcIssuer) }));
  }
  return usdc;
}

const [asIntake, intakeUsdc] = await Promise.all([
  connect(corridor.router, intakeKey),
  trustUsdc(intakeKey),
]);
// The service is its own facilitator. Its fee account must not be the intake account.
const facilitator = new ExactStellarScheme([createEd25519Signer(feesKey.secret(), NETWORK)], {
  rpcConfig: { url: rpcUrl },
});

/** Why the router would refuse to be paid for `id` now. */
async function refusal(id: string): Promise<string | undefined> {
  const request = await corridor.request(id);
  if (!request) return "there is no such request";
  if (request.status !== "Open") return `the request is ${request.status}`;
  if (request.requestExpires.getTime() <= Date.now()) return "the request has expired";
  if (await read<boolean>(asIntake, "is_paused", {})) return "Corridor is paused";
  return undefined;
}

const x402 = new X402({
  usdc: external.usdc,
  intake: intakeKey.publicKey(),
  verify: (payload, wanted) => facilitator.verify(payload, wanted),
  settle: (payload, wanted) => facilitator.settle(payload, wanted),
  refusal,
  paidBy: async (id) => (await corridor.receipt(id))?.payer,
  pay: async (id) => {
    const request = await corridor.request(id);
    if (!request) throw new Error("the request is not on the ledger");
    const { hash } = await call(asIntake, "pay", {
      payer: intakeKey.publicKey(),
      id: fromHex(id),
      asset: external.usdc,
      amount_in: request.usdcRequired,
      min_usdc: request.usdcRequired,
    });
    return hash;
  },
  refund: async (to, amount) =>
    (await call(intakeUsdc, "transfer", { from: intakeKey.publicKey(), to, amount })).hash,
  jobs: store<X402Job>("x402.json"),
  log,
});

async function payWithX402(call: Call) {
  const request = await knownRequest(call);
  const header = call.headers["payment-signature"];
  return x402.handle(
    {
      id: request.id,
      status: request.status,
      usdcRequired: request.usdcRequired,
      expiresAt: request.requestExpires,
    },
    `${process.env.SITE_URL ?? `http://localhost:${PORT}`}/v1/requests/${request.id}/x402`,
    Array.isArray(header) ? header[0] : header,
  );
}

// ---------- health ----------

async function health() {
  const check = async (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      () => "unreachable",
    );
  const guard = await connect(corridor.deployment.contracts.priceGuard.id, relayerKey);
  const [stellar, anchorUp, oracles] = await Promise.all([
    check(server.getHealth()),
    check(fetch(`${anchor.sep38}/info`, { signal: AbortSignal.timeout(5_000) })),
    check(read(guard, "check_peg", { asset: external.usdc })),
  ]);
  return { stellar, anchor: anchorUp, oracles, router: corridor.router };
}

// ---------- start ----------

const REQUEST = "^/v1/requests/([0-9a-fA-F]{64})";
const routes: Route[] = [
  ["GET", /^\/v1\/health$/, health],
  // New payout accounts must let this service's key in, whoever runs the service.
  [
    "GET",
    /^\/v1\/config$/,
    async () => ({
      router: corridor.router,
      cashoutKey: cashoutKey.publicKey(),
      sponsor: sponsorKey.publicKey(),
      x402: { network: NETWORK, payTo: intakeKey.publicKey(), facilitator: feesKey.publicKey() },
    }),
  ],
  // For payees who sign with a passkey: the service pays their network fees.
  [
    "POST",
    /^\/v1\/accounts$/,
    async ({ body }) =>
      sponsor.createAccount(hexBytes(body, "credential_id"), hexBytes(body, "public_key")),
  ],
  ["POST", /^\/v1\/sponsor$/, async ({ body }) => sponsor.sponsor(String(body.xdr))],
  ["GET", /^\/v1\/quotes$/, quote],
  ["POST", /^\/v1\/requests\/prepare$/, prepare],
  ["GET", new RegExp(`${REQUEST}$`), async (call) => progress(requestId(call))],
  [
    "GET",
    new RegExp(`${REQUEST}/payment-options$`),
    async (call) => corridor.paymentOptions(await knownRequest(call)),
  ],
  [
    "POST",
    new RegExp(`${REQUEST}/cashout$`),
    async (call) => {
      const { id, status, quoteHash: key } = await knownRequest(call);
      if (status !== "Paid" && status !== "Held") {
        throw new BadRequest(`The request is ${status}, so there is nothing to pay out`, 409);
      }
      if (!quotes.get(key)) throw new BadRequest("This request was not quoted here", 409);
      void payouts.start(id);
      return progress(id);
    },
  ],
  ["POST", new RegExp(`${REQUEST}/burn$`), reportBurn],
  ["POST", new RegExp(`${REQUEST}/form$`), payeeForm],
  ["GET", new RegExp(`${REQUEST}/x402$`), payWithX402],
];

serve(routes, log, {
  app: files(fileURLToPath(new URL("../../web/dist", import.meta.url))),
  allow: limiter(300),
  clientHeader: process.env.CLIENT_IP_HEADER,
}).listen(PORT, () => log("listening", { port: PORT, router: corridor.router }));
// In a container nothing else stops us. Records are written in one go, so this is safe.
process.on("SIGTERM", () => process.exit(0));
payouts.resume();
void x402.resume();
await Promise.all([watchPayments(), relayer.run()]);

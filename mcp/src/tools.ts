// Corridor's tools for AI agents, served over MCP: quote, ask to be paid,
// follow a request, read its receipt, and pay one with x402.
import type { Corridor, PaymentRequest, Progress, Quote, Receipt } from "@corridor/sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transaction } from "@stellar/stellar-sdk";
import { z } from "zod";

/** What the tools need from the world. Tests replace all of it. */
export interface ToolDeps {
  corridor: Pick<
    Corridor,
    | "request"
    | "receipt"
    | "progress"
    | "quote"
    | "createRequest"
    | "payoutAccount"
    | "hasPayoutAccount"
    | "createPayoutAccount"
  >;
  /** The agent's Stellar address. It owns the payout account and pays with x402. */
  wallet(): Promise<string>;
  /** Signs a transaction with the agent's key and submits it. Returns its result. */
  submit(tx: Transaction): Promise<{ hash: string; value?: unknown }>;
  payWithX402(id: string, maxUsd: number): Promise<unknown>;
  /** Where people open the app, for links. */
  site: string;
  /** The service the x402 endpoint is on. */
  service: string;
}

const ID = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, "a request ID is 64 hex characters")
  .describe("The request's ID, 64 hex characters");
const CENTS = z.number().int().min(1).max(100_000_000);

const usdc = (units: bigint) => (Number(units) / 1e7).toFixed(7).replace(/\.?0+$/, "");
const money = (cents: bigint | number, code: string) =>
  `${(Number(cents) / 100).toFixed(2)} ${code}`;

const json = (value: unknown) => ({
  content: [
    {
      type: "text" as const,
      text: JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2),
    },
  ],
});
const failure = (e: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }],
});
const guarded =
  <A>(work: (args: A) => Promise<unknown>) =>
  async (args: A) => {
    try {
      return json(await work(args));
    } catch (e) {
      return failure(e);
    }
  };

export function corridorServer(deps: ToolDeps): McpServer {
  const { corridor, site } = deps;
  const server = new McpServer({ name: "corridor", version: "0.1.0" });
  const links = (id: string) => ({
    pay: `${site}/pay/${id}`,
    receipt: `${site}/r/${id}`,
    x402: `${deps.service}/v1/requests/${id}/x402`,
  });

  /** The agent's payout account, created the first time. */
  async function payoutAccount() {
    const wallet = await deps.wallet();
    if (!(await corridor.hasPayoutAccount(wallet))) {
      await deps.submit(await corridor.createPayoutAccount(wallet));
    }
    return wallet;
  }

  const describeQuote = (q: Quote) => ({
    anchor: q.anchor.name,
    lands: money(q.fiatAmount, q.fiat),
    payer_sends: `${usdc(BigInt(q.usdc))} USDC`,
    anchor_fee: `${q.fee} USDC`,
    rate_locked_until: q.expiresAt,
    compared: q.compared,
  });

  server.registerTool(
    "get_quote",
    {
      title: "Get a quote",
      description:
        "A firm anchor quote: how much USDC a payer must send for the agent's wallet to " +
        "receive an amount of US dollars in a bank account. Testnet; nothing moves.",
      inputSchema: { amount_cents: CENTS.describe("What should land, in US cents") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded(async ({ amount_cents }: { amount_cents: number }) => {
      const wallet = await payoutAccount();
      return describeQuote(await corridor.quote({ wallet, fiat: "USD", amount: amount_cents }));
    }),
  );

  server.registerTool(
    "create_request",
    {
      title: "Ask to be paid",
      description:
        "Creates a payment request on Stellar testnet, paid to the agent's own payout account. " +
        "Returns a link to send to the payer, who can pay from Stellar, Base, Ethereum or Arc, " +
        "or from another agent with x402. Once paid, Corridor cashes it out through the anchor, " +
        "unless the anchor's rate would land less than the floor.",
      inputSchema: {
        amount_cents: CENTS.describe("What should land, in US cents"),
        floor_cents: CENTS.optional().describe(
          "The least that may land, in US cents. Defaults to 1% below the amount",
        ),
        expires_in_hours: z.number().min(1).max(720).default(24),
      },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    guarded(
      async (args: { amount_cents: number; floor_cents?: number; expires_in_hours: number }) => {
        const floor = args.floor_cents ?? Math.floor(args.amount_cents * 0.99);
        if (floor > args.amount_cents) throw new Error("The floor must not exceed the amount");
        const wallet = await payoutAccount();
        const quote = await corridor.quote({ wallet, fiat: "USD", amount: args.amount_cents });
        const tx = await corridor.createRequest(wallet, {
          quote,
          floor: BigInt(floor),
          expires: new Date(Date.now() + args.expires_in_hours * 3_600_000),
        });
        const { hash, value } = await deps.submit(tx);
        if (!(value instanceof Uint8Array)) throw new Error("The ledger returned no request ID");
        const id = Buffer.from(value).toString("hex");
        return {
          id,
          transaction: hash,
          payee: corridor.payoutAccount(wallet),
          ...describeQuote(quote),
          floor: money(floor, "USD"),
          links: links(id),
        };
      },
    ),
  );

  const describeRequest = (r: PaymentRequest, progress?: Progress, receipt?: Receipt) => ({
    id: r.id,
    status: r.status,
    payee: r.payee,
    asks: money(r.fiatAmount, r.fiatCode),
    floor: money(r.fiatFloor, r.fiatCode),
    payer_sends: `${usdc(r.usdcRequired)} USDC`,
    expires_at: r.requestExpires.toISOString(),
    paid_at: r.paidAt?.toISOString(),
    paid_by: receipt?.payer,
    arrived_from: receipt && (receipt.sourceDomain === 27 ? "Stellar" : "another chain"),
    cross_chain: progress?.burn,
    payout: progress?.cashout,
    links: links(r.id),
  });

  async function known(id: string) {
    const request = await corridor.request(id.toLowerCase());
    if (!request) throw new Error(`There is no request ${id} on the ledger`);
    return request;
  }

  server.registerTool(
    "get_status",
    {
      title: "Follow a request",
      description:
        "Where a request is: Open, Paid, CashedOut, Held (USDC kept because the rate fell " +
        "below the floor), Expired or Cancelled, with the payment and payout so far.",
      inputSchema: { id: ID },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded(async ({ id }: { id: string }) => {
      const request = await known(id);
      const [progress, receipt] = await Promise.all([
        corridor.progress(request.id).catch(() => undefined),
        request.paidAt ? corridor.receipt(request.id) : undefined,
      ]);
      return describeRequest(request, progress, receipt);
    }),
  );

  server.registerTool(
    "get_receipt",
    {
      title: "Read a receipt",
      description:
        "The on-chain receipt of a paid request: who paid, in which coin, how much USDC " +
        "settled and what was refunded. Read from the ledger, not from Corridor's records.",
      inputSchema: { id: ID },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded(async ({ id }: { id: string }) => {
      const request = await known(id);
      const receipt = await corridor.receipt(request.id);
      if (!receipt) throw new Error(`Request ${request.id} is ${request.status}, not paid yet`);
      return {
        request: request.id,
        status: request.status,
        payer: receipt.payer,
        coin: receipt.assetIn,
        paid_in: usdc(receipt.amountIn),
        settled: `${usdc(receipt.usdcOut)} USDC`,
        refunded_to_payer: receipt.refund,
        arrived_from:
          receipt.sourceDomain === 27 ? "Stellar" : `CCTP domain ${receipt.sourceDomain}`,
        ledger: receipt.ledger,
        page: links(request.id).receipt,
      };
    }),
  );

  server.registerTool(
    "pay_request",
    {
      title: "Pay a request",
      description:
        "Pays an open request in USDC from the agent's wallet, through Corridor's x402 " +
        "endpoint. Refuses to pay more than max_usd. Testnet USDC only.",
      inputSchema: {
        id: ID,
        max_usd: z.number().positive().max(100).describe("The most the agent will pay, in USD"),
      },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    guarded(async ({ id, max_usd }: { id: string; max_usd: number }) => {
      const request = await known(id);
      return deps.payWithX402(request.id, max_usd);
    }),
  );

  return server;
}

// Corridor client for browsers and Node: reads requests from the ledger,
// builds the transactions a wallet signs, and talks to the quote service.
import {
  Address,
  contract,
  hash,
  nativeToScVal,
  rpc,
  StrKey,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  buildAsAccount,
  contractAddress,
  createAccountOperation,
  delegatedSigner,
  externalSigner,
  RULE,
  walletSalt,
} from "./account.ts";
import { quoteBurn, routes, type SourceName } from "./burn.ts";
import { concat, fromHex, toHex } from "./bytes.ts";
import { type Network, testnet } from "./network.ts";

export { fromHex, toHex } from "./bytes.ts";
export { submit, TransactionFailed, testnet } from "./network.ts";

/** One USDC on Stellar, which uses 7 decimals. */
export const ONE = 10_000_000n;

// ---------- on-chain types ----------

/** The router's `Status`, a u32 enum. */
export const STATUS = ["Open", "Paid", "CashedOut", "Held", "Expired", "Cancelled"] as const;
export type Status = (typeof STATUS)[number];

export interface PaymentRequest {
  id: string;
  payee: string;
  fiatCode: string;
  /** Fiat amounts are in cents. */
  fiatAmount: bigint;
  fiatFloor: bigint;
  usdcRequired: bigint;
  anchor: string;
  quoteHash: string;
  quoteExpires: Date;
  requestExpires: Date;
  maxSlippageBps: number;
  status: Status;
  paidAt?: Date;
}

export interface Receipt {
  payer: string;
  assetIn: string;
  amountIn: bigint;
  usdcOut: bigint;
  refund: bigint;
  /** CCTP domain the payment came from. 27 is Stellar itself. */
  sourceDomain: number;
  ledger: number;
}

export type EventName =
  "created" | "paid" | "cashout" | "held" | "expired" | "cancelled" | "refunded";
export interface RequestEvent {
  name: EventName;
  hash: string;
  ledger: number;
  at: Date;
}

/** The parts of deployments.json the client needs. */
export interface Deployment {
  contracts: Record<
    "router" | "priceGuard" | "cashoutPolicy" | "ed25519Verifier" | "demoPayeeAccount",
    { id: string; wasmHash: string }
  >;
  coins: Record<string, { asset: string; contract: string }>;
  external: {
    usdc: string;
    usdcIssuer: string;
    soroswapRouter: string;
    testAnchorAccount: string;
    testAnchorWebAuth: string;
  };
  cashoutKey: string;
}

export interface PaymentOption {
  chain: "stellar" | "base" | "ethereum" | "arc";
  coin: string;
  contract: string;
  /** What to send, in the coin's smallest unit. */
  amount: string;
  decimals: number;
}

// ---------- service types ----------

export interface Quote {
  id: string;
  hash: string;
  anchor: { name: string; account: string; simulated: boolean };
  fiat: string;
  /** What lands, in cents. */
  fiatAmount: number;
  /** What the payer must deliver, in USDC with 7 decimals. */
  usdc: string;
  /** The anchor's fee, in USDC. */
  fee: string;
  /** Fiat per USDC after the fee. */
  rate: number;
  expiresAt: string;
}

/** What only the service knows: the other chain's transaction and the payout. */
export interface Progress {
  burn?: { source: string; hash: string; relay?: string; outcome?: string };
  cashout?: {
    state: "pending" | "held" | "withdrawing" | "paid_anchor" | "completed" | "delayed";
    payment?: string;
    anchorTransaction?: string;
    /** Fiat the anchor says it paid, as a decimal string. */
    landed?: string;
    requoted?: string;
    attempts: number;
    error?: string;
  };
}

// ---------- errors ----------

/** A contract refused the call, so nothing moved. `code` is its error's name. */
export class Refused extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`The contract refused the call: ${code}`);
    this.code = code;
  }
}

/** The payer's wallet holds too little of the coin. */
export class NotEnough extends Error {
  readonly held: bigint;
  readonly needed: bigint;
  constructor(held: bigint, needed: bigint) {
    super("The wallet does not hold enough of this coin");
    this.held = held;
    this.needed = needed;
  }
}

// ---------- the client ----------

type Args = Record<string, unknown>;

export class Corridor {
  readonly network: Network;
  readonly deployment: Deployment;
  readonly #rpcUrl: string;
  readonly #service?: string;
  readonly #clients = new Map<string, Promise<contract.Client>>();

  constructor(options: { deployment: Deployment; rpcUrl?: string; serviceUrl?: string }) {
    this.#rpcUrl = options.rpcUrl ?? "https://soroban-testnet.stellar.org";
    this.network = testnet(this.#rpcUrl);
    this.deployment = options.deployment;
    this.#service = options.serviceUrl?.replace(/\/$/, "");
  }

  get router() {
    return this.deployment.contracts.router.id;
  }

  // ---------- reading the ledger ----------

  async request(id: string): Promise<PaymentRequest | undefined> {
    return (await this.requests([id]))[0];
  }

  /** Reads requests in one call. Leaves out IDs that do not exist. */
  async requests(ids: string[]): Promise<PaymentRequest[]> {
    const found = await this.#entries(ids.map((id) => ["Request", fromHex(id)]));
    return found.map((r) => ({
      id: toHex(r.id as Uint8Array),
      payee: r.payee as string,
      fiatCode: r.fiat_code as string,
      fiatAmount: r.fiat_amount as bigint,
      fiatFloor: r.fiat_floor as bigint,
      usdcRequired: r.usdc_required as bigint,
      anchor: r.anchor as string,
      quoteHash: toHex(r.quote_hash as Uint8Array),
      quoteExpires: date(r.quote_expires as bigint),
      requestExpires: date(r.request_expires as bigint),
      maxSlippageBps: r.max_slippage_bps as number,
      status: STATUS[r.status as number],
      paidAt: r.paid_at ? date(r.paid_at as bigint) : undefined,
    }));
  }

  async receipt(id: string): Promise<Receipt | undefined> {
    const [r] = await this.#entries([["Receipt", fromHex(id)]]);
    return (
      r && {
        payer: r.payer as string,
        assetIn: r.asset_in as string,
        amountIn: r.amount_in as bigint,
        usdcOut: r.usdc_out as bigint,
        refund: r.refund as bigint,
        sourceDomain: r.source_domain as number,
        ledger: r.ledger as number,
      }
    );
  }

  /** How many requests a payee has made. */
  async requestCount(payee: string): Promise<bigint> {
    const [count = 0n] = await this.#entries([["RequestCount", payee]], (v) => v as bigint);
    return count;
  }

  /** A payee's requests, newest first. Needs no indexer (see the router's `request_id`). */
  async requestsOf(payee: string, limit = 50): Promise<PaymentRequest[]> {
    const count = await this.requestCount(payee);
    const newest = Array.from({ length: Math.min(Number(count), limit) }, (_, i) =>
      requestId(this.router, payee, count - 1n - BigInt(i)),
    );
    const found = new Map((await this.requests(newest)).map((r) => [r.id, r]));
    return newest.flatMap((id) => found.get(id) ?? []);
  }

  /**
   * What happened to a request, oldest first. Public RPC servers only keep
   * about a week of events, so older requests come back empty.
   */
  async history(id: string, aroundLedger?: number): Promise<RequestEvent[]> {
    const { server } = this.network;
    const latest = (await server.getLatestLedger()).sequence;
    const { oldestLedger } = await server.getHealth();
    const from = Math.max((aroundLedger ?? latest) - DAY_LEDGERS, oldestLedger + 10);
    const filters: rpc.Api.EventFilter[] = [
      {
        type: "contract",
        contractIds: [this.router],
        topics: [["*", nativeToScVal(fromHex(id)).toXDR("base64"), "**"]],
      },
    ];
    const events: RequestEvent[] = [];
    let page = await server.getEvents({ startLedger: from, filters, limit: 100 });
    // One call covers a limited range of ledgers, so follow the cursor.
    for (let calls = 0; calls < 8; calls++) {
      for (const e of page.events) {
        events.push({
          name: scValToNative(e.topic[0]) as EventName,
          hash: e.txHash,
          ledger: e.ledger,
          at: new Date(e.ledgerClosedAt),
        });
      }
      const next = await server.getEvents({ cursor: page.cursor, filters, limit: 100 });
      if (next.cursor === page.cursor || (!next.events.length && calls >= 3)) break;
      page = next;
    }
    return events;
  }

  /** Router storage entries, decoded. Missing entries are left out. */
  async #entries<T = Record<string, unknown>>(
    keys: [string, Uint8Array | string][],
    decode: (value: unknown) => T = (value) => value as T,
  ): Promise<T[]> {
    if (!keys.length) return [];
    const router = new Address(this.router).toScAddress();
    const { entries } = await this.network.server.getLedgerEntries(
      ...keys.map(([name, value]) =>
        xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract: router,
            key: xdr.ScVal.scvVec([
              nativeToScVal(name, { type: "symbol" }),
              typeof value === "string" ? new Address(value).toScVal() : nativeToScVal(value),
            ]),
            durability: xdr.ContractDataDurability.persistent,
          }),
        ),
      ),
    );
    return entries.flatMap(({ val }) =>
      val.type === "contractData" ? [decode(scValToNative(val.contractData.val))] : [],
    );
  }

  // ---------- paying ----------

  /**
   * How much of `coin` delivers `usdc`: the pool's price plus a 0.5% buffer.
   * The payer gets back whatever the swap yields beyond the request.
   */
  async coinAmount(coin: string, usdc: bigint): Promise<bigint> {
    if (coin === this.deployment.external.usdc) return usdc;
    const soroswap = await this.#client(this.deployment.external.soroswapRouter);
    const { result } = await contract.Client.invoke<{ unwrap(): bigint[] }>(
      soroswap,
      "router_get_amounts_in",
      { amount_out: usdc, path: [coin, this.deployment.external.usdc] },
    );
    return (result.unwrap()[0] * 1_005n) / 1_000n;
  }

  /** Every way to pay a request, with the exact amount to send. */
  async paymentOptions(request: PaymentRequest): Promise<PaymentOption[]> {
    const { external, coins } = this.deployment;
    const onStellar = [
      ["USDC", external.usdc],
      ...Object.entries(coins).map(([name, { contract: id }]) => [name, id]),
    ];
    const options = await Promise.allSettled([
      ...onStellar.map(async ([coin, id]) => ({
        chain: "stellar" as const,
        coin,
        contract: id,
        amount: (await this.coinAmount(id, request.usdcRequired)).toString(),
        decimals: 7,
      })),
      ...Object.entries(routes).map(async ([chain, source]) => ({
        chain: chain as SourceName,
        coin: "USDC",
        contract: source.usdc,
        amount: (await quoteBurn(source, request.usdcRequired)).amount.toString(),
        decimals: 6,
      })),
    ]);
    // A route that is down right now is simply not offered.
    return options.flatMap((o) => (o.status === "fulfilled" ? [o.value] : []));
  }

  /** A payment for the payer's wallet to sign. Throws `Refused` if it would fail. */
  async pay(payer: string, request: PaymentRequest, coin: string, amountIn: bigint) {
    // A token contract's error codes overlap with the router's, so rule out
    // the common case before asking the router.
    const held = (await this.balance(coin, payer)) ?? 0n;
    if (held < amountIn) throw new NotEnough(held, amountIn);
    return this.#build(this.router, payer, "pay", {
      payer,
      id: fromHex(request.id),
      asset: coin,
      amount_in: amountIn,
      min_usdc: request.usdcRequired,
    });
  }

  expire = (source: string, id: string) =>
    this.#build(this.router, source, "expire", { id: fromHex(id) });

  // ---------- the payee's payout account ----------

  /** The wallet's payout account. Every wallet has one address, known up front. */
  payoutAccount(wallet: string) {
    return contractAddress(wallet, walletSalt(wallet, this.router), this.network.passphrase);
  }

  hasPayoutAccount = (wallet: string) =>
    this.network.server.getContractInstance(this.payoutAccount(wallet)).then(
      () => true,
      () => false,
    );

  /** Deploys the wallet's payout account. Only needed once. */
  async createPayoutAccount(wallet: string): Promise<Transaction> {
    const { contracts, external } = this.deployment;
    const cashoutKey = await this.#cashoutKey();
    const operation = createAccountOperation(wallet, walletSalt(wallet, this.router), {
      wasmHash: contracts.demoPayeeAccount.wasmHash,
      owner: delegatedSigner(wallet),
      cashout: externalSigner(
        contracts.ed25519Verifier.id,
        new Uint8Array(StrKey.decodeEd25519PublicKey(cashoutKey)),
      ),
      policy: contracts.cashoutPolicy.id,
      router: this.router,
      usdc: external.usdc,
      webAuth: [external.testAnchorWebAuth],
    });
    const { server, passphrase } = this.network;
    const tx = new TransactionBuilder(await server.getAccount(wallet), {
      fee: "1000000",
      networkPassphrase: passphrase,
    })
      .addOperation(operation)
      .setTimeout(300)
      .build();
    return server.prepareTransaction(tx);
  }

  /** A request paid to the wallet's payout account, for the wallet to sign. */
  createRequest(
    wallet: string,
    input: { quote: Quote; floor: bigint; expires: Date; maxSlippageBps?: number },
  ): Promise<Transaction> {
    const { quote, floor, expires } = input;
    const seconds = (at: Date) => BigInt(Math.floor(at.getTime() / 1_000));
    const quoteExpires = new Date(Math.min(Date.parse(quote.expiresAt), expires.getTime()));
    return this.#asPayee(wallet, "create_request", {
      payee: this.payoutAccount(wallet),
      input: {
        fiat_code: quote.fiat,
        fiat_amount: BigInt(quote.fiatAmount),
        fiat_floor: floor,
        usdc_required: BigInt(quote.usdc),
        anchor: quote.anchor.account,
        quote_hash: fromHex(quote.hash),
        quote_expires: seconds(quoteExpires),
        request_expires: seconds(expires),
        max_slippage_bps: input.maxSlippageBps ?? 100,
      },
    });
  }

  cancel = (wallet: string, id: string) => this.#asPayee(wallet, "cancel", { id: fromHex(id) });

  /** Moves USDC out of the payout account. The wallet owns it and may do this any time. */
  withdraw(wallet: string, to: string, amount: bigint): Promise<Transaction> {
    const args = [
      new Address(this.payoutAccount(wallet)).toScVal(),
      new Address(to).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ];
    return this.#signAsPayee(wallet, this.deployment.external.usdc, "transfer", args);
  }

  /** A coin's balance, or undefined for an account that does not accept the coin. */
  async balance(coin: string, holder: string): Promise<bigint | undefined> {
    const client = await this.#client(coin);
    const tx = await contract.Client.invoke<bigint>(client, "balance", { id: holder });
    const noTrustline = tx.simulation && rpc.Api.isSimulationError(tx.simulation);
    return noTrustline ? undefined : tx.result;
  }

  /** A swap straight on the exchange. The app uses it to hand out test coins. */
  swap = (source: string, from: string, to: string, amountIn: bigint) =>
    this.#build(this.deployment.external.soroswapRouter, source, "swap_exact_tokens_for_tokens", {
      amount_in: amountIn,
      amount_out_min: 0n,
      path: [from, to],
      to: source,
      deadline: BigInt(Math.floor(Date.now() / 1_000) + 600),
    });

  async #asPayee(wallet: string, method: string, args: Args) {
    const router = await this.#client(this.router);
    const values = router.spec.funcArgsToScVals(method, args);
    return this.#signAsPayee(wallet, this.router, method, values);
  }

  #signAsPayee(wallet: string, callee: string, method: string, args: xdr.ScVal[]) {
    const signer = { account: this.payoutAccount(wallet), rule: RULE.owner, wallet };
    return buildAsAccount(this.network, { contract: callee, method, args }, signer, wallet).catch(
      refused(this.#clients.get(callee)),
    );
  }

  // ---------- contract calls ----------

  #client(id: string): Promise<contract.Client> {
    let client = this.#clients.get(id);
    if (!client) {
      client = contract.Client.from({
        contractId: id,
        networkPassphrase: this.network.passphrase,
        rpcUrl: this.#rpcUrl,
      });
      client.catch(() => this.#clients.delete(id));
      this.#clients.set(id, client);
    }
    return client;
  }

  async #build(id: string, source: string, method: string, args: Args): Promise<Transaction> {
    const client = await this.#client(id);
    const tx = await contract.Client.invoke(client, method, args, { publicKey: source });
    if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) {
      return refused(this.#clients.get(id))(new Error(tx.simulation.error));
    }
    void tx.simulationData; // throws if the call needs anything else first
    return tx.built!;
  }

  // ---------- the quote service ----------

  get hasService() {
    return this.#service !== undefined;
  }

  /** A firm anchor quote that lands `amount` cents for `wallet`'s payout account. */
  quote(input: { wallet: string; fiat: string; amount: number }): Promise<Quote> {
    const query = new URLSearchParams({
      account: this.payoutAccount(input.wallet),
      fiat: input.fiat,
      amount: String(input.amount),
    });
    return this.#call(`/v1/quotes?${query}`);
  }

  /** The key that will send payouts: the service's own, limited by cashout_policy. */
  async #cashoutKey(): Promise<string> {
    if (!this.hasService) return this.deployment.cashoutKey;
    const config = await this.#call<{ router: string; cashoutKey: string }>("/v1/config");
    if (config.router !== this.router) throw new Error("The service runs on another deployment");
    return config.cashoutKey;
  }

  progress = (id: string) => this.#call<Progress>(`/v1/requests/${id}`);

  /** Tries a held or delayed payout again. */
  cashOut = (id: string) => this.#call<Progress>(`/v1/requests/${id}/cashout`, {});

  /** Tells the service about a burn, so that it relays it without waiting. */
  reportBurn = (id: string, source: string, hash: string) =>
    this.#call<Progress>(`/v1/requests/${id}/burn`, { source, hash });

  async #call<T>(path: string, body?: unknown): Promise<T> {
    if (!this.#service) throw new Error("No quote service is configured");
    const response = await fetch(this.#service + path, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error ?? `The service answered ${response.status}`);
    return answer as T;
  }
}

// ---------- helpers ----------

const DAY_LEDGERS = 17_280;
const date = (seconds: bigint) => new Date(Number(seconds) * 1_000);

/** The ID of a payee's request number `index`, as the router derives it. */
export function requestId(router: string, payee: string, index: bigint): string {
  const count = new Uint8Array(8);
  new DataView(count.buffer).setBigUint64(0, index);
  const seed = [router, payee].map((id) => new Uint8Array(new Address(id).toScVal().toXDR()));
  return toHex(hash(concat(...seed, count)));
}

/** Turns a failed simulation into `Refused` when a contract error caused it. */
const refused =
  (client?: Promise<contract.Client>) =>
  async (error: unknown): Promise<never> => {
    const code = Number(/Error\(Contract, #(\d+)\)/.exec(String(error))?.[1]);
    if (!code) throw error;
    const cases = (await client)?.spec.errorCases() ?? [];
    const name = cases.find((e) => e.value === code)?.name.toString();
    throw new Refused(name ?? `error ${code}`);
  };

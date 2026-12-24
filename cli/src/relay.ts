// CCTP relayer. Finishes cross-chain payments on Stellar: it redeems each
// attested burn through the router, which settles the request or refunds the
// payer. Anyone can run one, because the message alone decides where money goes.
//
//   node src/relay.ts            watch every source chain
//   node src/relay.ts base       watch one chain
//   node src/relay.ts base 0x…   finish one burn and exit
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  contractBytes32,
  HOOK_TAG,
  type SourceName,
  STELLAR_DOMAIN,
  sources,
  tokenMessenger,
  tokenMessengerAbi,
} from "@corridor/sdk/cctp";
import { BaseError, parseEventLogs } from "viem";
import {
  type Attested,
  attested,
  chainClient,
  expirationLedger,
  isAddressedTo,
  reattest,
  requestOf,
  sourceArg,
} from "./cctp.ts";
import { writeJson } from "./json-file.ts";
import {
  accounts,
  type Client,
  call,
  connect,
  explorer,
  loadDeployment,
  root,
  server,
  simulationError,
} from "./stellar.ts";

// ---------- one message ----------

export interface Relayed {
  outcome: "settled" | "refunded" | "already done";
  hash?: string;
}

/** The router reports these when a payment can never settle as things stand. */
const REFUNDABLE = ["NotOpen", "RequestExpired", "UnknownRequest", "InsufficientPayment", "Paused"];

/** Settles the message, or refunds it if its request can no longer be paid. */
export async function relay(router: Client, args: Attested): Promise<Relayed> {
  const blocked = await simulationError(router, "settle_cctp", { ...args });
  if (!blocked) {
    return { outcome: "settled", hash: (await call(router, "settle_cctp", { ...args })).hash };
  }
  if (blocked === "MessageUsed") return { outcome: "already done" };
  const deadline = expirationLedger(args.message);
  if (deadline && deadline <= (await server.getLatestLedger()).sequence) {
    await reattest(args.message);
    throw new Error("the attestation expired, asked Circle for a new one");
  }
  if (!REFUNDABLE.includes(blocked)) throw new Error(`settle_cctp: ${blocked}`);
  // The router itself refuses to refund a payment that can still settle, so a
  // pause delays a good payment instead of bouncing it.
  return { outcome: "refunded", hash: (await call(router, "refund_cctp", { ...args })).hash };
}

/** Waits for Circle, then relays everything the burn sent to the router. */
export async function finishBurn(
  router: Client,
  source: SourceName,
  burnTx: string,
): Promise<Relayed> {
  const routerId = router.options.contractId;
  for (;;) {
    const messages = await attested(sources[source].domain, burnTx);
    const message = messages?.find((m) => isAddressedTo(m.message, routerId));
    if (message) return relay(router, message);
    if (messages) throw new Error(`${burnTx} does not pay through this router`);
    await sleep(3_000);
  }
}

// ---------- watching ----------

const HOOK_PREFIX = `0x${Buffer.from(HOOK_TAG).toString("hex")}`;
/** Public RPCs cap how many blocks one log query may cover. Base allows 200. */
const BLOCK_RANGE = 200n;
const POLL_MS = 5_000;
/** Queries per chain per round, so a backlog of blocks never holds up a known burn. */
const RANGES_PER_ROUND = 20;
const MAX_DELAY_MS = 10 * 60_000;
/** Circle signs within minutes. A hash it has not seen after this long is not a burn. */
const GIVE_UP_MS = 2 * 86_400_000;

/** The block ranges to read next, from `from` toward `head`, at most `limit` of them. */
export function ranges(from: bigint, head: bigint, limit = RANGES_PER_ROUND): [bigint, bigint][] {
  const out: [bigint, bigint][] = [];
  for (let start = from; start <= head && out.length < limit; start += BLOCK_RANGE) {
    const end = start + BLOCK_RANGE - 1n;
    out.push([start, end < head ? end : head]);
  }
  return out;
}

/** When to ask Circle again about a burn queued `age` ago, or undefined to stop asking. */
export const nextLook = (age: number) =>
  age > GIVE_UP_MS ? undefined : Math.min(Math.max(POLL_MS, age / 10), MAX_DELAY_MS);

interface Pending {
  source: SourceName;
  burnTx: string;
  attempts: number;
  retryAt: number;
  /** When it was queued. */
  since?: number;
}
interface State {
  router: string;
  nextBlock: Partial<Record<SourceName, string>>;
  pending: Pending[];
}

export interface Listener {
  found?(burn: { source: SourceName; burnTx: string; request: string }): void;
  relayed?(burn: { source: SourceName; burnTx: string; request: string }, result: Relayed): void;
}

const reason = (e: unknown) =>
  e instanceof BaseError ? e.details : e instanceof Error ? e.message.split("\n")[0] : String(e);

/** Watches the source chains and relays every payment to the router. */
export class Relayer {
  readonly #router: Client;
  readonly #names: SourceName[];
  readonly #listener: Listener;
  readonly #file: string;
  readonly #state: State;

  constructor(router: Client, names: SourceName[], stateFile: string, listener: Listener = {}) {
    this.#router = router;
    this.#names = names;
    this.#listener = listener;
    this.#file = stateFile;
    const saved: State | undefined = existsSync(stateFile)
      ? JSON.parse(readFileSync(stateFile, "utf8"))
      : undefined;
    const id = router.options.contractId;
    this.#state = saved?.router === id ? saved : { router: id, nextBlock: {}, pending: [] };
  }

  /** Queues a burn. Safe to call twice: a finished one is "already done". */
  add(source: SourceName, burnTx: string) {
    if (this.#state.pending.some((p) => p.burnTx === burnTx)) return;
    this.#state.pending.push({ source, burnTx, attempts: 0, retryAt: 0, since: Date.now() });
    this.#save();
  }

  async run(): Promise<never> {
    console.log(`Relaying ${this.#names.join(", ")} payments to ${this.#state.router}`);
    for (;;) {
      // Burns the app reported come first. Scanning blocks only finds the ones
      // whose payer closed the page, and after downtime it has a backlog.
      // One at a time: the relayer's Stellar account has a single sequence number.
      for (const p of this.#state.pending.filter((p) => p.retryAt <= Date.now())) {
        try {
          await this.#advance(p);
        } catch (e) {
          p.attempts += 1;
          p.retryAt = Date.now() + Math.min(POLL_MS * 2 ** p.attempts, MAX_DELAY_MS);
          console.error(`${p.source}: ${p.burnTx} will be retried: ${reason(e)}`);
          this.#save();
        }
      }
      await Promise.all(
        this.#names.map((name) =>
          this.#scan(name).catch((e) => console.error(`${name}: ${reason(e)}`)),
        ),
      );
      await sleep(POLL_MS);
    }
  }

  #save() {
    writeJson(this.#file, this.#state);
  }

  /** Queues burns to this router that appeared since the last look. */
  async #scan(name: SourceName) {
    const client = chainClient(name);
    const recipient = contractBytes32(this.#state.router);
    const head = await client.getBlockNumber({ cacheTime: 0 });
    const from = BigInt(this.#state.nextBlock[name] ?? head);
    for (const [start, to] of ranges(from, head)) {
      const logs = await client.getLogs({ address: tokenMessenger, fromBlock: start, toBlock: to });
      for (const { args, transactionHash } of parseEventLogs({ abi: tokenMessengerAbi, logs })) {
        const ours =
          args.destinationDomain === STELLAR_DOMAIN &&
          args.mintRecipient === recipient &&
          args.hookData.startsWith(HOOK_PREFIX);
        if (!ours) continue;
        const request = args.hookData.slice(HOOK_PREFIX.length, HOOK_PREFIX.length + 64);
        console.log(`${name}: found burn ${transactionHash}`);
        this.add(name, transactionHash);
        this.#listener.found?.({ source: name, burnTx: transactionHash, request });
      }
      this.#state.nextBlock[name] = (to + 1n).toString();
    }
    this.#save();
  }

  async #advance(p: Pending) {
    const messages = await attested(sources[p.source].domain, p.burnTx);
    if (!messages) {
      p.since ??= Date.now();
      const wait = nextLook(Date.now() - p.since);
      if (wait === undefined) this.#drop(p);
      else p.retryAt = Date.now() + wait;
      return;
    }
    for (const message of messages.filter((m) => isAddressedTo(m.message, this.#state.router))) {
      const result = await relay(this.#router, message);
      const link = result.hash ? ` in ${explorer(result.hash)}` : "";
      console.log(`${p.source}: ${p.burnTx} ${result.outcome}${link}`);
      const request = requestOf(message.message);
      this.#listener.relayed?.({ source: p.source, burnTx: p.burnTx, request }, result);
    }
    this.#drop(p);
  }

  #drop(p: Pending) {
    this.#state.pending = this.#state.pending.filter((other) => other !== p);
    this.#save();
  }
}

if (import.meta.main) {
  const { relayer } = await accounts("relayer");
  const router = await connect(loadDeployment().contracts.router.id, relayer);
  const burnTx = process.argv[3];
  if (burnTx) {
    const { outcome, hash } = await finishBurn(router, sourceArg(), burnTx);
    console.log(`${outcome}${hash ? ` ${explorer(hash)}` : ""}`);
  } else {
    const names = process.argv[2] ? [sourceArg()] : (Object.keys(sources) as SourceName[]);
    await new Relayer(router, names, `${root}.corridor/relayer.json`).run();
  }
}

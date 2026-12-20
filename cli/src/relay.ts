// CCTP relayer. Finishes cross-chain payments on Stellar: it redeems each
// attested burn through the router, which settles the request or refunds the
// payer. Anyone can run one, because the message alone decides where money goes.
//
//   node src/relay.ts            watch every source chain
//   node src/relay.ts base       watch one chain
//   node src/relay.ts base 0x…   finish one burn and exit
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { BaseError, parseEventLogs } from "viem";
import {
  type Attested,
  HOOK_TAG,
  STELLAR_DOMAIN,
  type SourceName,
  attested,
  contractBytes32,
  expirationLedger,
  fromHex,
  isAddressedTo,
  publicClient,
  reattest,
  sourceArg,
  sources,
  tokenMessenger,
  tokenMessengerAbi,
} from "./cctp.ts";
import {
  type Client,
  accounts,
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

/** Public RPCs cap how many blocks one log query may cover. Base allows 200. */
const BLOCK_RANGE = 200n;
const POLL_MS = 5_000;
const MAX_DELAY_MS = 10 * 60_000;

interface Pending {
  source: SourceName;
  burnTx: string;
  attempts: number;
  retryAt: number;
}
interface State {
  router: string;
  nextBlock: Partial<Record<SourceName, string>>;
  pending: Pending[];
}

async function watch(router: Client, names: SourceName[]) {
  const routerId = router.options.contractId;
  const recipient = contractBytes32(routerId);
  const stateFile = `${root}.corridor/relayer.json`;
  const saved: State | undefined = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, "utf8"))
    : undefined;
  const state: State =
    saved?.router === routerId ? saved : { router: routerId, nextBlock: {}, pending: [] };
  mkdirSync(`${root}.corridor`, { recursive: true });
  const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2));

  /** Queues burns to this router that appeared since the last look. */
  async function scan(name: SourceName) {
    const client = publicClient(sources[name]);
    const head = await client.getBlockNumber({ cacheTime: 0 });
    let from = BigInt(state.nextBlock[name] ?? head);
    while (from <= head) {
      const to = from + BLOCK_RANGE - 1n < head ? from + BLOCK_RANGE - 1n : head;
      const logs = await client.getLogs({ address: tokenMessenger, fromBlock: from, toBlock: to });
      for (const { args, transactionHash } of parseEventLogs({ abi: tokenMessengerAbi, logs })) {
        const ours =
          args.destinationDomain === STELLAR_DOMAIN &&
          args.mintRecipient === recipient &&
          fromHex(args.hookData).subarray(0, HOOK_TAG.length).toString() === HOOK_TAG;
        if (ours && !state.pending.some((p) => p.burnTx === transactionHash)) {
          console.log(`${name}: found burn ${transactionHash}`);
          state.pending.push({ source: name, burnTx: transactionHash, attempts: 0, retryAt: 0 });
        }
      }
      from = to + 1n;
      state.nextBlock[name] = from.toString();
      save();
    }
  }

  async function advance(p: Pending) {
    const messages = await attested(sources[p.source].domain, p.burnTx);
    if (!messages) return;
    for (const message of messages.filter((m) => isAddressedTo(m.message, routerId))) {
      const { outcome, hash } = await relay(router, message);
      console.log(`${p.source}: ${p.burnTx} ${outcome}${hash ? ` in ${explorer(hash)}` : ""}`);
    }
    state.pending = state.pending.filter((other) => other !== p);
    save();
  }

  const reason = (e: unknown) =>
    e instanceof BaseError ? e.details : e instanceof Error ? e.message.split("\n")[0] : String(e);
  console.log(`Relaying ${names.join(", ")} payments to ${routerId}`);
  for (;;) {
    await Promise.all(
      names.map((name) => scan(name).catch((e) => console.error(`${name}: ${reason(e)}`))),
    );
    // One at a time: the relayer's Stellar account has a single sequence number.
    for (const p of state.pending.filter((p) => p.retryAt <= Date.now())) {
      try {
        await advance(p);
      } catch (e) {
        p.attempts += 1;
        p.retryAt = Date.now() + Math.min(POLL_MS * 2 ** p.attempts, MAX_DELAY_MS);
        console.error(`${p.source}: ${p.burnTx} will be retried: ${reason(e)}`);
        save();
      }
    }
    await sleep(POLL_MS);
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
    await watch(router, process.argv[2] ? [sourceArg()] : (Object.keys(sources) as SourceName[]));
  }
}

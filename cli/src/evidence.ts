// Checks the claims in deployments.json against public ledgers. Uses no keys
// and never asks a Corridor server.
import {
  type Corridor,
  type PaymentRequest,
  type Receipt,
  requestId,
  type Status,
} from "@corridor/sdk";
import { isSource, publicClient, sources } from "@corridor/sdk/cctp";
import { rpc, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import { contractError, type Deployment, hex, server } from "./stellar.ts";

export interface Check {
  group: string;
  name: string;
  /** Throws when the claim is false. Returns what it saw. */
  run(): Promise<string>;
}
export interface Outcome {
  group: string;
  name: string;
  ok: boolean;
  detail: string;
}

export function must(condition: unknown, problem: string): asserts condition {
  if (!condition) throw new Error(problem);
}

/**
 * Runs checks a few at a time, retrying what the network got wrong. Reports
 * each outcome as soon as those before it are in.
 */
export async function runChecks(
  checks: Check[],
  options: { parallel?: number; pause?: number; report?(outcome: Outcome): void } = {},
): Promise<Outcome[]> {
  const { parallel = 6, pause = 1_500, report } = options;
  const outcomes: Outcome[] = [];
  let reported = 0;
  const queue = checks.entries();
  const worker = async () => {
    for (const [i, { group, name, run }] of queue) {
      for (let attempt = 1; ; attempt++) {
        try {
          outcomes[i] = { group, name, ok: true, detail: await run() };
          break;
        } catch (error) {
          const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
          if (attempt === 3) {
            outcomes[i] = { group, name, ok: false, detail };
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, attempt * pause));
        }
      }
      for (; outcomes[reported]; reported++) report?.(outcomes[reported]);
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  return outcomes;
}

// ---------- transactions ----------

const HORIZON = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";

type Final = rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse;

interface Seen {
  successful: boolean;
  ledger: number;
  /** Only RPC has the events, and it keeps about a week of them. */
  full?: Final;
}

/** Finds a transaction. Falls back to Horizon, which keeps them for longer. */
export async function lookUp(hash: string): Promise<Seen> {
  const full = await server.getTransaction(hash);
  if (full.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
    const successful = full.status === rpc.Api.GetTransactionStatus.SUCCESS;
    return { successful, ledger: full.ledger, full };
  }
  const response = await fetch(`${HORIZON}/transactions/${hash}`, {
    signal: AbortSignal.timeout(15_000),
  });
  must(response.status !== 404, "the transaction does not exist");
  must(response.ok, `Horizon answered ${response.status}`);
  return (await response.json()) as Seen;
}

async function succeeded(hash: string) {
  const seen = await lookUp(hash);
  must(seen.successful, `transaction ${hash} failed`);
  return seen;
}

interface Event {
  contract?: string;
  name: string;
  topics: unknown[];
  data: unknown;
}

export const eventsOf = (seen: Seen): Event[] | undefined =>
  seen.full?.events.contractEventsXdr.flat().map((e: xdr.ContractEvent) => {
    const [name, ...topics] = e.body.v0.topics.map((t) => scValToNative(t));
    return {
      contract: e.contractId ? StrKey.encodeContract(e.contractId.toBytes()) : undefined,
      name: String(name),
      topics,
      data: scValToNative(e.body.v0.data),
    };
  });

/** A transaction succeeded, and the router reported `event` for this request in it. */
async function emitted(hash: string, router: string, event: string, id: string) {
  const seen = await succeeded(hash);
  const events = eventsOf(seen);
  if (events) {
    const found = events.some(
      (e) =>
        e.contract === router &&
        e.name === event &&
        e.topics[0] instanceof Uint8Array &&
        hex(e.topics[0]) === id,
    );
    must(found, `transaction ${hash} has no "${event}" event for this request`);
  }
  return `ledger ${seen.ledger}${events ? `, "${event}" event` : ", events no longer kept"}`;
}

// ---------- the record ----------

const short = (id: string) => `${id.slice(0, 8)}…`;

async function statusIs(corridor: Corridor, id: string, ...expected: Status[]) {
  const request = await corridor.request(id);
  must(request, "the request is not on the ledger");
  must(expected.includes(request.status), `the request is ${request.status}`);
  return request.status;
}

function contractChecks(d: Deployment): Check[] {
  const ours = Object.entries(d.contracts).map(([name, { id, wasmHash }]) => ({
    group: "Contracts",
    name,
    run: async () => {
      const { executable } = await server.getContractInstance(id);
      must(executable.type === "contractExecutableWasm", "it does not run Wasm");
      const live = hex(executable.wasmHash.toBytes());
      must(live === wasmHash, `it runs ${live}, not ${wasmHash}`);
      return `${id} runs ${short(live)}`;
    },
  }));
  const others = Object.entries(d.external)
    .filter(([, id]) => StrKey.isValidContract(id))
    .map(([name, id]) => ({
      group: "Contracts we call",
      name,
      run: async () => {
        await server.getContractInstance(id);
        return id;
      },
    }));
  return [...ours, ...others];
}

function attackChecks(d: Deployment): Check[] {
  const { router, priceGuard, cashoutPolicy } = d.contracts;
  return d.attacks.map(({ id, attack, code, error, hash }) => ({
    group: "Attack lab",
    name: `${id} ${attack}`,
    run: async () => {
      const seen = await lookUp(hash);
      if (code === undefined) {
        must(seen.successful, `transaction ${hash} failed`);
        const held = eventsOf(seen)?.some((e) => e.contract === router.id && e.name === "held");
        must(held !== false, `transaction ${hash} did not hold the request`);
        return "held, no payout";
      }
      must(!seen.successful, `transaction ${hash} went through`);
      if (!seen.full) return `failed in ledger ${seen.ledger}, reason no longer kept`;
      const failed = seen.full as rpc.Api.GetFailedTransactionResponse;
      const codes = [router, priceGuard, cashoutPolicy].map((c) => contractError(failed, c.id));
      must(codes.includes(code), `it failed with ${codes.filter(Boolean)}, not ${code}`);
      return `refused with ${error} #${code}`;
    },
  }));
}

function crossChainChecks(d: Deployment, corridor: Corridor): Check[] {
  return (d.cctp ?? []).flatMap(({ source, outcome, request, burn, relay }) => {
    const group = `From ${source}, ${outcome}`;
    return [
      {
        group,
        name: "burn on the other chain",
        run: async () => {
          must(isSource(source), `unknown chain ${source}`);
          const receipt = await publicClient(sources[source]).getTransactionReceipt({
            hash: burn as `0x${string}`,
          });
          must(receipt.status === "success", `burn ${burn} failed`);
          const named = receipt.logs.some((log) => log.data.includes(request));
          must(named, "the burn does not name this request");
          return `block ${receipt.blockNumber}, names the request`;
        },
      },
      {
        group,
        name: "arrival on Stellar",
        run: () =>
          outcome === "settled"
            ? emitted(relay, corridor.router, "paid", request)
            : emitted(relay, corridor.router, "refunded", request),
      },
      {
        group,
        name: "request",
        run: () =>
          outcome === "settled"
            ? statusIs(corridor, request, "Paid", "CashedOut", "Held")
            : statusIs(corridor, request, "Open", "Expired", "Cancelled"),
      },
    ];
  });
}

function x402Checks(d: Deployment, corridor: Corridor): Check[] {
  if (!d.x402) return [];
  const { request, payer, intake, created, transfer, payment } = d.x402;
  const group = "Paid by an agent with x402";
  return [
    {
      group,
      name: "request created",
      run: () => emitted(created, corridor.router, "created", request),
    },
    {
      group,
      name: "the agent's USDC transfer",
      run: async () => {
        const events = eventsOf(await succeeded(transfer));
        if (!events) return "succeeded, events no longer kept";
        const moved = events.find(
          (e) =>
            e.contract === d.external.usdc &&
            e.name === "transfer" &&
            e.topics[0] === payer &&
            e.topics[1] === intake,
        );
        must(moved, "no USDC went from the agent to the intake account");
        return `${Number(amountOf(moved.data)) / 1e7} USDC to ${short(intake)}`;
      },
    },
    {
      group,
      name: "paid through the router",
      run: () => emitted(payment, corridor.router, "paid", request),
    },
    {
      group,
      name: "receipt",
      run: async () => {
        const receipt = await corridor.receipt(request);
        must(receipt?.payer === intake, "the receipt names another payer");
        return `paid by the intake account, ${Number(receipt.usdcOut) / 1e7} USDC`;
      },
    },
  ];
}

function payoutChecks(d: Deployment, corridor: Corridor): Check[] {
  const { router } = d.contracts;
  return (d.cashouts ?? []).flatMap((c) => {
    const group = `Payout, ${c.outcome}`;
    const event = (name: string, hash: string, topic: string): Check => ({
      group,
      name,
      run: () => emitted(hash, router.id, topic, c.request),
    });
    const checks = [
      event("request created", c.created, "created"),
      event("paid", c.paid, "paid"),
      {
        group,
        name: "request",
        run: () => statusIs(corridor, c.request, c.outcome === "held" ? "Held" : "CashedOut"),
      },
    ];
    if (c.outcome === "held") return [...checks, event("held", c.held, "held")];
    if (c.outcome === "passkey") {
      checks.push({
        group,
        name: "only a passkey owns the account",
        run: async () => {
          const [request, key] = await Promise.all([
            corridor.request(c.request),
            corridor.passkeyOf(c.account),
            succeeded(c.setup),
          ]);
          must(request?.payee === c.account, "the request pays another account");
          must(key, "the account has another owner");
          return `P-256 key ${short(hex(key.subarray(1)))}`;
        },
      });
    }
    return [
      ...checks,
      {
        group,
        name: "USDC to the anchor",
        run: async () => {
          const events = eventsOf(await succeeded(c.payout));
          if (!events) return "succeeded, events no longer kept";
          const { usdc, testAnchorAccount } = d.external;
          const paid = events.some(
            (e) =>
              e.contract === usdc && e.name === "transfer" && e.topics[1] === testAnchorAccount,
          );
          must(paid, "no USDC went to the anchor");
          return `to ${short(testAnchorAccount)}`;
        },
      },
      event("payout recorded", c.recorded, "cashout"),
    ];
  });
}

// ---------- resource use ----------

/** The most a transaction may compute, as the network is configured now. */
async function instructionLimit(): Promise<number> {
  const configSettingId = xdr.ConfigSettingId.configSettingContractComputeV0;
  const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId }));
  const { val } = (await server.getLedgerEntries(key)).entries[0];
  must(
    val.type === "configSetting" && val.configSetting.type === "configSettingContractComputeV0",
    "the network did not return its limits",
  );
  return Number(val.configSetting.contractCompute.txMaxInstructions);
}

/** Each kind of call must stay under half of what the network allows. */
function resourceChecks(d: Deployment): Check[] {
  const step = (name: string) => d.transactions.find((t) => t.step === name)?.hash;
  const landed = d.cashouts?.find((c) => c.outcome === "landed");
  const calls = {
    "create a request": landed?.created,
    "pay in USDC": step("pay request in USDC"),
    "pay in another coin": step("pay request in tPYUSD"),
    "settle from another chain": d.cctp?.find((c) => c.outcome === "settled")?.relay,
    "send the payout": landed?.payout,
  };
  return Object.entries(calls).flatMap(([name, hash]) =>
    hash
      ? {
          group: "Resource use",
          name,
          run: async () => {
            const [{ full }, limit] = await Promise.all([lookUp(hash), instructionLimit()]);
            if (!full) return "no longer kept";
            const { envelopeXdr: envelope } = full;
            must(envelope.type === "envelopeTypeTx", "it is not a plain transaction");
            const { ext } = envelope.v1.tx;
            must(ext.type === "sorobanData", "it does not call a contract");
            const used = ext.sorobanData.resources.instructions;
            must(used < limit / 2, `it needs ${used} of ${limit} instructions`);
            const millions = (n: number) => (n / 1e6).toFixed(1);
            return `${millions(used)}M of ${millions(limit)}M instructions`;
          },
        }
      : [],
  );
}

/** Every claim in deployments.json. */
export const recordChecks = (d: Deployment, corridor: Corridor): Check[] => [
  ...contractChecks(d),
  ...d.transactions.map(({ step, hash }) => ({
    group: "Deployment",
    name: step,
    run: async () => `ledger ${(await succeeded(hash)).ledger}`,
  })),
  ...attackChecks(d),
  ...crossChainChecks(d, corridor),
  ...payoutChecks(d, corridor),
  ...x402Checks(d, corridor),
  ...resourceChecks(d),
];

// ---------- one request ----------

/** What must hold between a request and its receipt, whoever wrote them. */
export function checkReceipt(request: PaymentRequest, receipt: Receipt, usdc: string) {
  const { amountIn, usdcOut, refund } = receipt;
  must(usdcOut >= request.usdcRequired, "the payment is less than the request asked for");
  must(usdcOut === request.usdcRequired + refund, "the amounts do not add up");
  const direct = receipt.assetIn === usdc && receipt.sourceDomain === 27;
  must(!direct || amountIn === usdcOut, "the payer sent another amount");
}

/** Checks one request end to end. */
export function requestChecks(d: Deployment, corridor: Corridor, id: string): Check[] {
  const group = `Request ${short(id)}`;
  const load = async () => {
    const request = await corridor.request(id);
    must(request, "no such request on the router");
    return request;
  };
  return [
    {
      group,
      name: "on the ledger",
      run: async () => {
        const r = await load();
        const cents = (v: bigint) => (Number(v) / 100).toFixed(2);
        return `${r.status}, ${cents(r.fiatAmount)} ${r.fiatCode}, floor ${cents(r.fiatFloor)}`;
      },
    },
    {
      group,
      name: "ID belongs to the payee",
      run: async () => {
        const { payee } = await load();
        const count = await corridor.requestCount(payee);
        for (let i = 0n; i < count; i++) {
          if (requestId(corridor.router, payee, i) === id) return `${payee}, request ${i + 1n}`;
        }
        throw new Error("the ID was not derived from this payee");
      },
    },
    {
      group,
      name: "receipt adds up",
      run: async () => {
        const [request, receipt] = await Promise.all([load(), corridor.receipt(id)]);
        const unpaid = ["Open", "Expired", "Cancelled"].includes(request.status);
        if (unpaid) {
          must(!receipt, `the request is ${request.status} but has a receipt`);
          return "not paid, so no receipt";
        }
        must(receipt, `the request is ${request.status} but has no receipt`);
        checkReceipt(request, receipt, d.external.usdc);
        const usdc = (v: bigint) => (Number(v) / 1e7).toFixed(4);
        return `${usdc(request.usdcRequired)} USDC to the payee, ${usdc(receipt.refund)} back`;
      },
    },
    {
      group,
      name: "payment on the ledger",
      run: async () => {
        const [request, receipt] = await Promise.all([load(), corridor.receipt(id)]);
        if (!receipt) return "not paid";
        const paid = (await corridor.history(id, receipt.ledger)).find((e) => e.name === "paid");
        if (!paid) return `in ledger ${receipt.ledger}, events no longer kept`;
        must(paid.ledger === receipt.ledger, "the receipt names another ledger");
        const delivered = eventsOf(await succeeded(paid.hash))?.some(
          (e) =>
            e.contract === d.external.usdc &&
            e.topics.includes(request.payee) &&
            amountOf(e.data) === request.usdcRequired,
        );
        must(delivered !== false, "no USDC transfer to the payee in the payment");
        return `${paid.hash}`;
      },
    },
  ];
}

/** Transfers to a muxed address carry the amount in a map. */
const amountOf = (data: unknown) =>
  typeof data === "bigint" ? data : (data as { amount?: bigint } | null)?.amount;

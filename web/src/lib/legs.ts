// The settlement route: what has happened to a payment and what comes next.
import type { PaymentRequest, Progress, Receipt, RequestEvent } from "@corridor/sdk";

export type LegState = "done" | "active" | "pending" | "stopped";
export interface Leg {
  key: string;
  title: string;
  detail: string;
  state: LegState;
  /** A transaction on `chain` that proves the leg. */
  hash?: string;
  chain?: string;
  at?: Date;
}

export const CHAINS: Record<string, { name: string; domain: number; explorer: string }> = {
  stellar: {
    name: "Stellar",
    domain: 27,
    explorer: "https://stellar.expert/explorer/testnet/tx/",
  },
  base: { name: "Base", domain: 6, explorer: "https://sepolia.basescan.org/tx/" },
  ethereum: { name: "Ethereum", domain: 0, explorer: "https://sepolia.etherscan.io/tx/" },
  arc: { name: "Arc", domain: 26, explorer: "https://explorer.testnet.arc.io/tx/" },
};
export const chainOf = (domain: number) =>
  Object.keys(CHAINS).find((name) => CHAINS[name].domain === domain) ?? "stellar";

export interface Known {
  request: PaymentRequest;
  receipt?: Receipt;
  events: RequestEvent[];
  progress?: Progress;
}

/**
 * A request made straight on the router, as the demo and the attack lab do, without a quote
 * from Corridor's service. The service pays out only what it quoted, so its USDC stays put.
 */
export const unquoted = (request: PaymentRequest) => /^0{64}$/.test(request.quoteHash);

export function legs({ request, receipt, events, progress }: Known, coin?: string): Leg[] {
  const event = (name: RequestEvent["name"]) => events.find((e) => e.name === name);
  const { status } = request;
  const closed = status === "Expired" || status === "Cancelled";
  const paid = status === "Paid" || status === "Held" || status === "CashedOut";
  const route: Leg[] = [];

  // A burn that was refunded did not pay this request.
  const burn = progress?.burn?.outcome === "refunded" ? undefined : progress?.burn;
  const source = burn?.source ?? (receipt && chainOf(receipt.sourceDomain)) ?? "stellar";
  if (source !== "stellar") {
    route.push({
      key: "burn",
      title: `Sent from ${CHAINS[source].name}`,
      detail: "USDC burned for transfer",
      state: "done",
      hash: burn?.hash,
      chain: source,
    });
    route.push({
      key: "attest",
      title: "Confirmed by Circle",
      detail: paid ? "Transfer signed" : "Waiting for Circle's signature",
      state: paid ? "done" : closed ? "stopped" : "active",
    });
  }

  const swapped = source === "stellar" && coin !== undefined && coin !== "USDC";
  const payment = event("paid");
  const idle: LegState = closed ? "stopped" : source === "stellar" ? "active" : "pending";
  if (swapped) {
    route.push({
      key: "swap",
      title: `${coin} swapped to USDC`,
      detail: "Price checked by two oracles",
      state: "done",
      hash: payment?.hash,
      chain: "stellar",
      at: payment?.at,
    });
  }
  route.push({
    key: "paid",
    title: paid ? "Paid on Stellar" : closed ? status : "Waiting for payment",
    detail: paid
      ? "USDC in the payee's account"
      : closed
        ? "Nothing was taken"
        : "The link is open",
    state: paid ? "done" : idle,
    hash: payment?.hash,
    chain: "stellar",
    at: payment?.at ?? request.paidAt,
  });

  const payout = progress?.cashout;
  if (status === "Held") {
    const busy = payout?.state === "pending" || payout?.state === "withdrawing";
    route.push({
      key: "payout",
      title: busy ? "Trying the payout again" : "Payout on hold",
      detail: busy
        ? "Asking for a new rate"
        : "The rate is below the floor. The payee keeps the USDC",
      state: busy ? "active" : "stopped",
      hash: event("held")?.hash,
      chain: "stellar",
      at: event("held")?.at,
    });
  } else if (status === "Paid" && !payout && unquoted(request)) {
    route.push({
      key: "payout",
      title: "No automatic payout",
      detail: "Made without a Corridor quote, so the USDC stays with the payee",
      state: "stopped",
    });
  } else if (status === "Paid" && payout?.state === "needs_payee") {
    route.push({
      key: "payout",
      title: "Waiting for the payee",
      detail: "The payee fills in the anchor's form: identity and bank details, once",
      state: "active",
    });
  } else {
    const done = status === "CashedOut";
    const sent = payout?.payment;
    route.push({
      key: "payout",
      title: done
        ? "Paid out by the anchor"
        : payout?.state === "delayed"
          ? "Payout delayed"
          : "Anchor payout",
      detail: done
        ? "Local money sent"
        : payout?.state === "delayed"
          ? "The anchor is not answering. The payee keeps the USDC"
          : sent
            ? "The anchor has the USDC"
            : "Turns the USDC into local money",
      state: done ? "done" : payout?.state === "delayed" ? "stopped" : paid ? "active" : "pending",
      hash: sent ?? event("cashout")?.hash,
      chain: "stellar",
      at: event("cashout")?.at,
    });
  }
  return route;
}

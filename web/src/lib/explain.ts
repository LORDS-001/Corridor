// Turns errors into what happened, why, and what to do next.
import { NotEnough, Refused, TransactionFailed } from "@corridor/sdk";
import { units } from "./format.ts";

export interface Explanation {
  title: string;
  detail: string;
  /** Set when a transaction reached the ledger and failed there. */
  hash?: string;
}

const NOTHING_MOVED = "No funds moved.";

const REFUSALS: Record<string, [title: string, detail: string]> = {
  Paused: ["Corridor is paused", "Payments are switched off for now. Try again later."],
  InvalidInput: [
    "These amounts do not work",
    "The floor must be above zero and at most the target.",
  ],
  BadExpiry: ["The deadline does not work", "It must be in the future and at most 30 days away."],
  UnknownRequest: ["This request does not exist", "Check the link with the person who sent it."],
  RequestExpired: ["This request has expired", "Ask the payee for a new link."],
  NotExpired: ["This request is still open", "It can only be closed after its deadline."],
  NotOpen: ["This request is no longer open", "It was already paid, or the payee cancelled it."],
  BadStatus: ["This request has moved on", "It was already paid, cancelled or paid out."],
  AssetNotAllowed: ["This coin is not accepted", "Pay with USDC instead."],
  InsufficientPayment: ["The payment is too small", "Refresh the amount and try again."],
  SlippageExceeded: [
    "The swap gives too little",
    "The price moved. Refresh the amount or pay with USDC.",
  ],
  PegBroken: [
    "This coin is not trading at $1",
    "Its price is outside the safe range of $0.99 to $1.01. Pay with USDC instead.",
  ],
  StaleOracle: ["The price of this coin is out of date", "Pay with USDC, or try again later."],
  QuorumFailed: ["The price sources disagree", "Pay with USDC, or try again later."],
  RateDeviation: [
    "The swap price is off",
    "The pool's rate is too far from the market price. Pay with USDC instead.",
  ],
};

export function explain(error: unknown): Explanation {
  if (error instanceof Refused) {
    const known = REFUSALS[error.code];
    if (known) return { title: known[0], detail: `${known[1]} ${NOTHING_MOVED}` };
    return { title: "The payment was refused", detail: `Reason: ${error.code}. ${NOTHING_MOVED}` };
  }
  if (error instanceof NotEnough) {
    const [need, held] = [error.needed, error.held].map((v) => units(v));
    return {
      title: "Not enough in this wallet",
      detail: `The payment needs ${need}, and the wallet holds ${held}. ${NOTHING_MOVED}`,
    };
  }
  if (error instanceof TransactionFailed) {
    return {
      title: "The transaction failed",
      detail: `Things changed while you were signing. ${NOTHING_MOVED} Try again.`,
      hash: error.hash,
    };
  }
  const message =
    error instanceof Error ? error.message : String((error as Error)?.message ?? error);
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return {
      title: "The passkey was not used",
      detail: `You closed the prompt, or it timed out. ${NOTHING_MOVED}`,
    };
  }
  if (/reject|denied|declin|cancel|closed the modal/i.test(message)) {
    return { title: "Cancelled in the wallet", detail: NOTHING_MOVED };
  }
  if (/failed to fetch|networkerror|timed? ?out/i.test(message)) {
    return { title: "Could not reach the network", detail: "Check your connection and try again." };
  }
  if (/account not found/i.test(message)) {
    return {
      title: "This wallet is new to Stellar testnet",
      detail: "It needs some test XLM first. Use the button that adds test funds.",
    };
  }
  return { title: "That did not work", detail: message.split("\n")[0].slice(0, 240) };
}

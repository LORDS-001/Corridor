// x402: an agent pays a Corridor request with one HTTP call.
//
// GET /v1/requests/<id>/x402 answers 402 with what to pay. The agent signs a
// USDC transfer (x402's "exact" scheme on Stellar) and repeats the call with it
// in the PAYMENT-SIGNATURE header. The service then:
//   1. checks the request can still be paid, and the transfer pays exactly that;
//   2. submits the transfer to its intake account, paying the network fee;
//   3. pays the request from the intake account through the router, which
//      checks it as it checks every payment;
//   4. if the router refuses, because someone paid first, sends the USDC back.
// Each step is saved, so a restart finishes what was started.
//
// The money passes through the intake account for a few seconds. The router's
// `pay` needs the payer's authorization for the router call itself, while
// x402 payers authorize a plain token transfer, so it cannot go direct.
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type {
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import { BadRequest, Reply } from "./http.ts";

export const NETWORK = "stellar:testnet";
export const VERSION = 2;

/** What the agent pays for: a request, as the ledger has it. */
export interface Payable {
  id: string;
  status: string;
  /** USDC, 7 decimals. */
  usdcRequired: bigint;
  expiresAt: Date;
}

export interface X402Job {
  request: string;
  payer: string;
  amount: string;
  /** "refunding" is left for a person to check, so that nothing is sent back twice. */
  state: "received" | "paid" | "refunding" | "refunded";
  /** The agent's transfer to the intake account. */
  transfer: string;
  payment?: string;
  refund?: string;
  error?: string;
}

export interface X402Deps {
  usdc: string;
  intake: string;
  verify(payload: PaymentPayload, wanted: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, wanted: PaymentRequirements): Promise<SettleResponse>;
  /** Why the intake account could not pay the request now, or undefined. */
  refusal(id: string): Promise<string | undefined>;
  /** Who paid the request, if anyone has. */
  paidBy(id: string): Promise<string | undefined>;
  /** Pays the request from the intake account. Returns the transaction. */
  pay(id: string): Promise<string>;
  /** Sends `amount` USDC from the intake account back to `to`. */
  refund(to: string, amount: bigint): Promise<string>;
  jobs: {
    get(id: string): X402Job | undefined;
    put(id: string, job: X402Job): void;
    all(): Record<string, X402Job>;
  };
  log(event: string, fields: Record<string, unknown>): void;
}

const TIMEOUT_SECONDS = 60;

export class X402 {
  readonly #deps: X402Deps;
  /** Requests with a payment under way here. A second one waits its turn. */
  readonly #busy = new Set<string>();

  constructor(deps: X402Deps) {
    this.#deps = deps;
  }

  requirements(request: Payable): PaymentRequirements {
    return {
      scheme: "exact",
      network: NETWORK,
      asset: this.#deps.usdc,
      amount: request.usdcRequired.toString(),
      payTo: this.#deps.intake,
      maxTimeoutSeconds: TIMEOUT_SECONDS,
      extra: { areFeesSponsored: true },
    };
  }

  paymentRequired(request: Payable, url: string, error?: string): PaymentRequired {
    return {
      x402Version: VERSION,
      ...(error && { error }),
      resource: {
        url,
        description: `Pays Corridor request ${request.id}`,
        mimeType: "application/json",
      },
      accepts: [this.requirements(request)],
    };
  }

  /** Answers one call to the x402 endpoint. */
  async handle(request: Payable, url: string, signature?: string): Promise<Reply> {
    const done = this.#deps.jobs.get(request.id);
    if (done?.state === "paid") return this.#paid(done);
    if (request.status !== "Open") {
      throw new BadRequest(`The request is ${request.status}, so it cannot be paid`, 409);
    }
    if (request.expiresAt.getTime() < Date.now() + TIMEOUT_SECONDS * 1_000) {
      throw new BadRequest("The request expires too soon to pay it this way", 409);
    }
    const required = this.paymentRequired(request, url);
    const unpaid = (error: string) => {
      const answer = { ...required, error };
      return new Reply(402, answer, { "payment-required": encodePaymentRequiredHeader(answer) });
    };
    if (!signature) return unpaid("Payment required");

    let payload: PaymentPayload;
    try {
      payload = decodePaymentSignatureHeader(signature);
    } catch {
      return unpaid("The PAYMENT-SIGNATURE header is not an x402 payment");
    }
    const wanted = required.accepts[0];
    const offered = payload.accepted;
    if (
      payload.x402Version !== VERSION ||
      offered?.scheme !== wanted.scheme ||
      offered.network !== wanted.network ||
      offered.asset !== wanted.asset ||
      offered.amount !== wanted.amount ||
      offered.payTo !== wanted.payTo
    ) {
      return unpaid("The payment is not for what this request asks");
    }
    if (this.#busy.has(request.id)) {
      throw new BadRequest("Another payment for this request is under way", 409);
    }
    this.#busy.add(request.id);
    try {
      return await this.#take(request, payload, wanted, unpaid);
    } finally {
      this.#busy.delete(request.id);
    }
  }

  async #take(
    request: Payable,
    payload: PaymentPayload,
    wanted: PaymentRequirements,
    unpaid: (error: string) => Reply,
  ): Promise<Reply> {
    const { log, jobs } = this.#deps;
    // Turn away what the router would refuse before the money moves.
    const refusal = await this.#deps.refusal(request.id);
    if (refusal) throw new BadRequest(`The request cannot be paid now: ${refusal}`, 409);

    const check = await this.#deps.verify(payload, wanted);
    if (!check.isValid) {
      return unpaid(check.invalidMessage ?? check.invalidReason ?? "The payment is not valid");
    }
    const settled = await this.#deps.settle(payload, wanted);
    if (!settled.success) {
      return unpaid(settled.errorMessage ?? settled.errorReason ?? "The transfer failed");
    }
    const job: X402Job = {
      request: request.id,
      payer: settled.payer ?? check.payer ?? "",
      amount: wanted.amount,
      state: "received",
      transfer: settled.transaction,
    };
    jobs.put(request.id, job);
    log("x402_received", { request: request.id, payer: job.payer, transfer: job.transfer });
    const finished = await this.finish(job);
    if (finished.state === "paid") return this.#paid(finished);
    throw new BadRequest(
      `The request could not be paid, so the USDC went back in ${finished.refund}`,
      409,
    );
  }

  /** Pays the request with money already received, or returns it. Safe to repeat. */
  async finish(job: X402Job): Promise<X402Job> {
    const { jobs, log } = this.#deps;
    if (job.state !== "received") return job;
    let next: X402Job;
    try {
      next = { ...job, state: "paid", payment: await this.#deps.pay(job.request) };
    } catch (e) {
      // The payment may have landed with its answer lost, or before a restart.
      if ((await this.#deps.paidBy(job.request)) === this.#deps.intake) {
        next = { ...job, state: "paid" };
      } else {
        // Paid by someone else meanwhile, or expired: the money goes back.
        // A failure that is not the router's leaves the job to be tried again.
        const refusal = await this.#deps.refusal(job.request).catch(() => undefined);
        if (!refusal) throw e;
        jobs.put(job.request, { ...job, state: "refunding", error: refusal });
        const refund = await this.#deps.refund(job.payer, BigInt(job.amount));
        next = { ...job, state: "refunded", error: refusal, refund };
      }
    }
    jobs.put(job.request, next);
    log(`x402_${next.state}`, { request: job.request, payment: next.payment, refund: next.refund });
    return next;
  }

  /** Finishes payments a restart interrupted. */
  async resume() {
    for (const job of Object.values(this.#deps.jobs.all())) {
      if (job.state === "refunding") {
        this.#deps.log("x402_check_refund", { request: job.request, payer: job.payer });
      }
      if (job.state !== "received") continue;
      await this.finish(job).catch((e) =>
        this.#deps.log("x402_resume_failed", { request: job.request, error: String(e) }),
      );
    }
  }

  #paid(job: X402Job): Reply {
    const response: SettleResponse = {
      success: true,
      payer: job.payer,
      transaction: job.transfer,
      network: NETWORK,
    };
    return new Reply(
      200,
      {
        request: job.request,
        status: "Paid",
        payer: job.payer,
        transfer: job.transfer,
        payment: job.payment,
        receipt: `/r/${job.request}`,
      },
      { "payment-response": encodePaymentResponseHeader(response) },
    );
  }
}

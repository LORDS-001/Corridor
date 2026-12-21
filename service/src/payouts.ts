// Runs cash-outs: one at a time, retried with backoff, resumed after a restart.
import type { CashoutJob } from "@corridor/cli/cashout.ts";
import type { Progress } from "@corridor/sdk";

const MAX_ATTEMPTS = 5;

export interface PayoutDeps {
  /** Runs or resumes a request's cash-out. Must be safe to call again. */
  cashOut(id: string): Promise<CashoutJob>;
  jobs: { get(id: string): CashoutJob | undefined; all(): Record<string, CashoutJob> };
  log(event: string, fields: Record<string, unknown>): void;
  sleep(ms: number): Promise<unknown>;
  firstDelayMs?: number;
}

/**
 * The cash-out key is one Stellar account, which can only have one transaction
 * in flight, so jobs run one after the other. A job that keeps failing gives up
 * after five attempts. The money stays in the payee's account, and the payee
 * can ask for another try.
 */
export class Payouts {
  readonly #deps: PayoutDeps;
  readonly #waiting = new Set<string>();
  readonly #gaveUp = new Set<string>();
  #tail: Promise<unknown> = Promise.resolve();

  constructor(deps: PayoutDeps) {
    this.#deps = deps;
  }

  /** Queues a request unless it is queued already. Resolves when it is done. */
  start(id: string): Promise<unknown> {
    if (this.#waiting.has(id)) return this.#tail;
    this.#waiting.add(id);
    this.#gaveUp.delete(id);
    this.#tail = this.#tail.then(() => this.#run(id));
    return this.#tail;
  }

  /** Continues what a previous process left unfinished. */
  resume() {
    for (const [id, job] of Object.entries(this.#deps.jobs.all())) {
      if (job.state === "withdrawing" || job.state === "paid_anchor") void this.start(id);
    }
  }

  progress(id: string): Progress["cashout"] {
    const job = this.#deps.jobs.get(id);
    const busy = this.#waiting.has(id);
    if (!job) return busy ? { state: "pending", attempts: 0 } : undefined;
    return {
      state: this.#gaveUp.has(id)
        ? "delayed"
        : job.state === "held" && busy
          ? "pending"
          : job.state,
      payment: job.payment,
      anchorTransaction: job.withdrawal,
      landed: job.landed,
      requoted: job.quote?.buy_amount,
      attempts: job.attempts,
      error: job.last_error,
    };
  }

  async #run(id: string) {
    const { cashOut, log, sleep, firstDelayMs = 4_000 } = this.#deps;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const job = await cashOut(id);
        log("cashout", { request: id, state: job.state, payment: job.payment });
        this.#waiting.delete(id);
        return;
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        log("cashout_failed", { request: id, attempt, error });
        if (attempt < MAX_ATTEMPTS) await sleep(firstDelayMs * 2 ** (attempt - 1));
      }
    }
    this.#waiting.delete(id);
    this.#gaveUp.add(id);
  }
}

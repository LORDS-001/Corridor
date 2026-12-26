import assert from "node:assert/strict";
import { test } from "node:test";
import { type CashoutJob, meetsFloor } from "@corridor/cli/cashout.ts";
import { Payouts } from "../src/payouts.ts";

function setup(run: (id: string, attempt: number) => Partial<CashoutJob> | Error) {
  const jobs = new Map<string, CashoutJob>();
  const calls: string[] = [];
  const delays: number[] = [];
  const payouts = new Payouts({
    async cashOut(id) {
      calls.push(id);
      const attempts = calls.filter((c) => c === id).length;
      const result = run(id, attempts);
      const job: CashoutJob = {
        ...(jobs.get(id) ?? { request: id, state: "withdrawing" }),
        ...(result instanceof Error ? { last_error: result.message } : result),
        attempts,
      };
      jobs.set(id, job);
      if (result instanceof Error) throw result;
      return job;
    },
    jobs: { get: (id) => jobs.get(id), all: () => Object.fromEntries(jobs) },
    log() {},
    async sleep(ms) {
      delays.push(ms);
    },
    firstDelayMs: 100,
  });
  return { payouts, jobs, calls, delays };
}

test("a payout runs once and reports what landed", async () => {
  const { payouts, calls } = setup(() => ({ state: "completed", landed: "5.0", payment: "ab" }));
  assert.equal(payouts.progress("a"), undefined);
  const done = payouts.start("a");
  assert.equal(payouts.progress("a")?.state, "pending");
  await Promise.all([done, payouts.start("a"), payouts.start("a")]);
  assert.deepEqual(calls, ["a"]);
  assert.equal(payouts.progress("a")?.state, "completed");
  assert.equal(payouts.progress("a")?.landed, "5.0");
});

test("a failing payout backs off, then succeeds", async () => {
  const { payouts, delays } = setup((_, attempt) =>
    attempt < 3 ? new Error("anchor 503") : { state: "completed" },
  );
  await payouts.start("a");
  assert.deepEqual(delays, [100, 200]);
  assert.equal(payouts.progress("a")?.state, "completed");
});

test("after five failures the payout is delayed, and can be asked for again", async () => {
  let up = false;
  const { payouts, calls } = setup(() =>
    up ? { state: "completed" } : new Error("anchor unreachable"),
  );
  await payouts.start("a");
  assert.equal(calls.length, 5);
  assert.equal(payouts.progress("a")?.state, "delayed");
  assert.equal(payouts.progress("a")?.error, "anchor unreachable");
  up = true;
  await payouts.start("a");
  assert.equal(payouts.progress("a")?.state, "completed");
});

test("one broken payout does not stop the next", async () => {
  const { payouts } = setup((id) => (id === "bad" ? new Error("no") : { state: "completed" }));
  await Promise.all([payouts.start("bad"), payouts.start("good")]);
  assert.equal(payouts.progress("bad")?.state, "delayed");
  assert.equal(payouts.progress("good")?.state, "completed");
});

test("a held payout can be tried again later", async () => {
  const { payouts } = setup((_, attempt) => ({ state: attempt === 1 ? "held" : "completed" }));
  await payouts.start("a");
  assert.equal(payouts.progress("a")?.state, "held");
  const again = payouts.start("a");
  assert.equal(payouts.progress("a")?.state, "pending");
  await again;
  assert.equal(payouts.progress("a")?.state, "completed");
});

test("a restart resumes unfinished payouts only", async () => {
  const { payouts, jobs, calls } = setup(() => ({ state: "completed" }));
  for (const [id, state] of [
    ["mid", "withdrawing"],
    ["sent", "paid_anchor"],
    ["done", "completed"],
    ["kept", "held"],
  ] as const) {
    jobs.set(id, { request: id, state, attempts: 1 });
  }
  payouts.resume();
  await payouts.start("mid");
  assert.deepEqual(calls.sort(), ["mid", "sent"]);
});

test("a quote may land the floor exactly, but never a cent less", () => {
  assert.equal(meetsFloor({ buy_amount: "4.95" }, 495n), true);
  assert.equal(meetsFloor({ buy_amount: "5" }, 495n), true);
  assert.equal(meetsFloor({ buy_amount: "4.9499" }, 495n), false);
  assert.equal(meetsFloor({ buy_amount: "0.1" }, 11n), false);
});

test("a payout waits for the payee's form, then finishes", async () => {
  const { payouts, calls, delays } = setup((_, attempt) =>
    attempt < 3
      ? { state: "needs_payee", form: "https://anchor.example/form" }
      : { state: "completed" },
  );
  await payouts.start("a");
  assert.equal(payouts.progress("a")?.state, "needs_payee");
  for (let i = 0; i < 20 && payouts.progress("a")?.state !== "completed"; i++) {
    await new Promise((done) => setImmediate(done));
  }
  assert.equal(payouts.progress("a")?.state, "completed");
  assert.equal(calls.length, 3);
  // Waiting is not failing: no back-off, only the regular look.
  assert.deepEqual(delays, [30_000, 30_000]);
});

test("progress never shows the payee's form", () => {
  const { payouts, jobs } = setup(() => ({ state: "completed" }));
  jobs.set("a", {
    request: "a",
    state: "needs_payee",
    form: "https://anchor.example/secret",
    attempts: 1,
  });
  assert.doesNotMatch(JSON.stringify(payouts.progress("a")), /secret/);
});

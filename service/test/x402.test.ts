import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { BadRequest, type Reply } from "../src/http.ts";
import { type Payable, X402, type X402Deps, type X402Job } from "../src/x402.ts";

const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const INTAKE = "GINTAKE";
const AGENT = "GAGENT";
const URL = "https://corridor.test/v1/requests/ab/x402";

const open = (): Payable => ({
  id: "ab",
  status: "Open",
  usdcRequired: 12_500_000n,
  expiresAt: new Date(Date.now() + 3_600_000),
});

/** A fake ledger and facilitator. `payee` is who the router says paid. */
function setup(overrides: Partial<X402Deps> = {}) {
  const saved = new Map<string, X402Job>();
  const calls: string[] = [];
  let paidBy: string | undefined;
  const deps: X402Deps = {
    usdc: USDC,
    intake: INTAKE,
    verify: async () => {
      calls.push("verify");
      return { isValid: true, payer: AGENT };
    },
    settle: async () => {
      calls.push("settle");
      return {
        success: true,
        payer: AGENT,
        transaction: "transfer-tx",
        network: "stellar:testnet",
      };
    },
    refusal: async () => (paidBy && paidBy !== INTAKE ? "the request is Paid" : undefined),
    paidBy: async () => paidBy,
    pay: async () => {
      calls.push("pay");
      paidBy = INTAKE;
      return "pay-tx";
    },
    refund: async (to, amount) => {
      calls.push(`refund ${to} ${amount}`);
      return "refund-tx";
    },
    jobs: {
      get: (id) => saved.get(id),
      put: (id, job) => saved.set(id, job),
      all: () => Object.fromEntries(saved),
    },
    log: () => {},
    ...overrides,
  };
  const x402 = new X402(deps);
  const payment = (amount = "12500000"): string => {
    const accepted = { ...x402.requirements(open()), amount };
    const payload: PaymentPayload = { x402Version: 2, accepted, payload: { transaction: "AAAA" } };
    return encodePaymentSignatureHeader(payload);
  };
  return {
    x402,
    deps,
    saved,
    calls,
    payment,
    paidElsewhere: () => {
      paidBy = "GSOMEONE";
    },
  };
}

const rejects = (work: Promise<unknown>, status: number) =>
  assert.rejects(work, (e) => e instanceof BadRequest && e.status === status);

test("without a payment it answers 402 with exactly what to pay", async () => {
  const { x402 } = setup();
  const reply: Reply = await x402.handle(open(), URL);
  assert.equal(reply.status, 402);
  const required = decodePaymentRequiredHeader(reply.headers["payment-required"]);
  assert.deepEqual(required.accepts, [
    {
      scheme: "exact",
      network: "stellar:testnet",
      asset: USDC,
      amount: "12500000",
      payTo: INTAKE,
      maxTimeoutSeconds: 60,
      extra: { areFeesSponsored: true },
    },
  ]);
  assert.equal(required.resource.url, URL);
});

test("a payment settles the transfer, then pays the request through the router", async () => {
  const { x402, calls, saved, payment } = setup();
  const reply = await x402.handle(open(), URL, payment());
  assert.equal(reply.status, 200);
  assert.deepEqual(calls, ["verify", "settle", "pay"]);
  assert.equal(saved.get("ab")?.state, "paid");
  const response = decodePaymentResponseHeader(reply.headers["payment-response"]);
  assert.deepEqual([response.success, response.transaction], [true, "transfer-tx"]);

  // Asking again shows the payment, and pays nothing more.
  const again = await x402.handle({ ...open(), status: "Paid" }, URL, payment());
  assert.equal(again.status, 200);
  assert.deepEqual(calls, ["verify", "settle", "pay"]);
});

test("a payment for another amount, or garbage, is turned away before anything moves", async () => {
  const { x402, calls, payment } = setup();
  for (const header of [payment("1"), "not base64 json"]) {
    assert.equal((await x402.handle(open(), URL, header)).status, 402);
  }
  assert.deepEqual(calls, []);
});

test("a request that is no longer open cannot be paid", async () => {
  const { x402, calls, payment } = setup();
  await rejects(x402.handle({ ...open(), status: "Cancelled" }, URL, payment()), 409);
  await rejects(x402.handle({ ...open(), expiresAt: new Date() }, URL, payment()), 409);
  assert.deepEqual(calls, []);
});

test("if someone pays first while the transfer lands, the agent gets the USDC back", async () => {
  const ctx = setup({
    pay: async () => {
      ctx.paidElsewhere();
      throw new Error("pay failed in transaction x");
    },
  });
  await rejects(ctx.x402.handle(open(), URL, ctx.payment()), 409);
  assert.deepEqual(ctx.calls, ["verify", "settle", `refund ${AGENT} 12500000`]);
  assert.deepEqual(
    [ctx.saved.get("ab")?.state, ctx.saved.get("ab")?.refund],
    ["refunded", "refund-tx"],
  );
});

test("a payment that landed with its answer lost is not refunded", async () => {
  const ctx = setup();
  ctx.deps.pay = async () => {
    // The router recorded the intake account as payer, but the answer never came.
    ctx.deps.paidBy = async () => INTAKE;
    throw new Error("timed out");
  };
  assert.equal((await ctx.x402.handle(open(), URL, ctx.payment())).status, 200);
  assert.equal(ctx.saved.get("ab")?.state, "paid");
  assert.ok(!ctx.calls.some((c) => c.startsWith("refund")));
});

test("a failure that is not the router's leaves the money to be paid on resume", async () => {
  let down = true;
  const ctx = setup();
  const pay = ctx.deps.pay;
  ctx.deps.pay = async (id) => {
    if (down) throw new Error("fetch failed");
    return pay(id);
  };
  await assert.rejects(ctx.x402.handle(open(), URL, ctx.payment()), /fetch failed/);
  assert.equal(ctx.saved.get("ab")?.state, "received");
  down = false;
  await ctx.x402.resume();
  assert.equal(ctx.saved.get("ab")?.state, "paid");
});

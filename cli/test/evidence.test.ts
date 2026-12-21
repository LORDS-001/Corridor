import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaymentRequest, Receipt } from "@corridor/sdk";
import { type Check, checkReceipt, must, runChecks } from "../src/evidence.ts";

const check = (name: string, run: Check["run"]): Check => ({ group: "g", name, run });

test("a check that throws fails with its reason", async () => {
  const outcomes = await runChecks(
    [
      check("good", async () => "seen"),
      check("bad", async () => {
        must(false, "the hash is wrong");
        return "never";
      }),
    ],
    { pause: 0 },
  );
  assert.deepEqual(
    outcomes.map((o) => [o.name, o.ok, o.detail]),
    [
      ["good", true, "seen"],
      ["bad", false, "the hash is wrong"],
    ],
  );
});

test("a network slip is retried", async () => {
  let calls = 0;
  const [outcome] = await runChecks(
    [
      check("flaky", async () => {
        if (++calls < 3) throw new Error("fetch failed");
        return "ok";
      }),
    ],
    { pause: 0 },
  );
  assert.equal(outcome.ok, true);
  assert.equal(calls, 3);
});

test("outcomes are reported in order, whichever finishes first", async () => {
  const names: string[] = [];
  const slow = (ms: number) => () =>
    new Promise<string>((resolve) => setTimeout(() => resolve("ok"), ms));
  await runChecks([check("a", slow(30)), check("b", slow(1)), check("c", slow(10))], {
    report: (o) => names.push(o.name),
  });
  assert.deepEqual(names, ["a", "b", "c"]);
});

const usdc = "USDC";
const request = { usdcRequired: 100n } as PaymentRequest;
const receipt = {
  assetIn: usdc,
  amountIn: 130n,
  usdcOut: 130n,
  refund: 30n,
  sourceDomain: 27,
} as Receipt;

test("a receipt that adds up passes", () => checkReceipt(request, receipt, usdc));

test("a receipt that pays too little fails", () => {
  assert.throws(() => checkReceipt(request, { ...receipt, usdcOut: 99n }, usdc), /less than/);
});

test("a receipt that hides what the payer sent fails", () => {
  assert.throws(() => checkReceipt(request, { ...receipt, amountIn: 150n }, usdc), /another/);
});

test("a receipt that loses part of the refund fails", () => {
  assert.throws(() => checkReceipt(request, { ...receipt, refund: 29n }, usdc), /do not add up/);
});

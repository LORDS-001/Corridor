import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NotEnough,
  type PaymentRequest,
  Refused,
  type Status,
  TransactionFailed,
} from "@corridor/sdk";
import { explain } from "../src/lib/explain.ts";
import { fiat, parseCents, short, timeLeft, units } from "../src/lib/format.ts";
import { type Known, legs } from "../src/lib/legs.ts";

test("money is exact at any size", () => {
  assert.equal(fiat(5n), "0.05");
  assert.equal(fiat(50_000_000), "500,000.00");
  assert.equal(fiat(900_719_925_474_099_312n), "9,007,199,254,740,993.12");
  assert.equal(units(62_500_000n), "6.25");
  assert.equal(units("6250813", 6), "6.250813");
  assert.equal(units(10_000_000_000n), "1,000");
  assert.equal(units(1n), "0.0000001");
});

test("typed amounts become whole cents, or nothing", () => {
  assert.deepEqual(["5", "5.5", "5.05", " 0.01 "].map(parseCents), [500, 550, 505, 1]);
  for (const bad of ["", "0", "0.00", "-1", "1e3", "1.234", "1,000", ".5", "abc"]) {
    assert.equal(parseCents(bad), undefined, bad);
  }
});

test("times and addresses shorten", () => {
  const now = Date.now();
  assert.deepEqual(
    [86_399, 250, 9, -5].map((s) => timeLeft(new Date(now + s * 1_000), now)),
    ["23h 59m", "4m 10s", "9s", "0s"],
  );
  assert.equal(short("GABCDEFGHIJKLMNOPXYZ7"), "GABC…XYZ7");
});

test("every refusal says that no funds moved", () => {
  for (const code of ["PegBroken", "NotOpen", "RequestExpired", "SomethingNew"]) {
    assert.match(explain(new Refused(code)).detail, /No funds moved\./, code);
  }
  assert.match(explain(new NotEnough(0n, 62_500_000n)).detail, /needs 6\.25.*holds 0\./);
  assert.equal(explain(new TransactionFailed("abc")).hash, "abc");
  assert.equal(explain(new Error("User rejected the request")).title, "Cancelled in the wallet");
});

const request = (status: Status): PaymentRequest => ({
  id: "00",
  payee: "C",
  fiatCode: "USD",
  fiatAmount: 500n,
  fiatFloor: 495n,
  usdcRequired: 62_500_000n,
  anchor: "G",
  quoteHash: "",
  quoteExpires: new Date(),
  requestExpires: new Date(),
  maxSlippageBps: 100,
  status,
});
const states = (known: Partial<Known> & { request: PaymentRequest }, coin?: string) =>
  legs({ events: [], ...known }, coin).map((l) => `${l.key}:${l.state}`);
const burn = { source: "base", hash: "0x1" };

test("a Stellar payment goes from waiting to paid out", () => {
  assert.deepEqual(states({ request: request("Open") }), ["paid:active", "payout:pending"]);
  assert.deepEqual(states({ request: request("Paid") }), ["paid:done", "payout:active"]);
  assert.deepEqual(states({ request: request("CashedOut") }), ["paid:done", "payout:done"]);
  assert.deepEqual(states({ request: request("Paid") }, "tPYUSD"), [
    "swap:done",
    "paid:done",
    "payout:active",
  ]);
});

test("a payment from Base waits for Circle first", () => {
  assert.deepEqual(states({ request: request("Open"), progress: { burn } }), [
    "burn:done",
    "attest:active",
    "paid:pending",
    "payout:pending",
  ]);
});

test("a refunded burn is not shown as this request's payment", () => {
  const progress = { burn: { ...burn, outcome: "refunded" } };
  assert.deepEqual(states({ request: request("Cancelled"), progress }), [
    "paid:stopped",
    "payout:pending",
  ]);
});

test("a request made without a quote says it has no automatic payout", () => {
  const raw = { ...request("Paid"), quoteHash: "0".repeat(64) };
  assert.deepEqual(states({ request: raw }), ["paid:done", "payout:stopped"]);
  assert.equal(legs({ request: raw, events: [] }).at(-1)?.title, "No automatic payout");
  assert.deepEqual(states({ request: { ...raw, status: "CashedOut" } }), [
    "paid:done",
    "payout:done",
  ]);
});

test("a held or delayed payout stops, and a retry starts it again", () => {
  const held = request("Held");
  assert.deepEqual(states({ request: held }), ["paid:done", "payout:stopped"]);
  const cashout = { attempts: 1 };
  assert.deepEqual(
    states({ request: held, progress: { cashout: { ...cashout, state: "pending" } } }),
    ["paid:done", "payout:active"],
  );
  assert.deepEqual(
    states({ request: request("Paid"), progress: { cashout: { ...cashout, state: "delayed" } } }),
    ["paid:done", "payout:stopped"],
  );
});

test("a payout waiting for the payee's form is under way, and says so", () => {
  const progress = { cashout: { state: "needs_payee" as const, attempts: 1 } };
  assert.deepEqual(states({ request: request("Paid"), progress }), ["paid:done", "payout:active"]);
  assert.equal(
    legs({ request: request("Paid"), progress, events: [] }).at(-1)?.title,
    "Waiting for the payee",
  );
});

test("closing the passkey prompt is not reported as a failure", () => {
  const closed = new DOMException("The operation was not allowed.", "NotAllowedError");
  assert.match(explain(closed).title, /passkey was not used/);
  assert.match(explain(closed).detail, /No funds moved/);
});

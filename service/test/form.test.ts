import assert from "node:assert/strict";
import { test } from "node:test";
import { formMessage } from "@corridor/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { formSigner } from "../src/form.ts";

const ID = "ab".repeat(32);
const NOW = 1_800_000_000;
const payee = Keypair.random();
const signed = (key: Keypair, id = ID, at = NOW) => ({
  wallet: key.publicKey(),
  at,
  signature: Buffer.from(key.sign(Buffer.from(formMessage(id, at)))).toString("hex"),
});

test("the payee's own signature opens the form", () => {
  assert.equal(formSigner(ID, signed(payee), NOW + 10), payee.publicKey());
});

test("anything else is refused", () => {
  const other = Keypair.random();
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ["someone else signed", { ...signed(other), wallet: payee.publicKey() }, /Only the payee/],
    ["another request", signed(payee, "cd".repeat(32)), /Only the payee/],
    ["an old signature", signed(payee, ID, NOW - 600), /time now/],
    ["no wallet", { ...signed(payee), wallet: "nobody" }, /Stellar account/],
    ["a short signature", { ...signed(payee), signature: "00" }, /64 bytes/],
  ];
  for (const [name, body, reason] of cases) {
    assert.throws(() => formSigner(ID, body, NOW), reason, name);
  }
});

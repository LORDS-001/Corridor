import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { burnAmount, hookData } from "../src/cctp.ts";

const id = Buffer.alloc(32, 0xaa);
const key = Buffer.alloc(32, 0xbb);
const hook = (kind: string) => `0x43524431${"aa".repeat(32)}${kind}${"bb".repeat(32)}`;

// The router's parser is tested against this same layout in cctp.rs.
test("hook data names the request and the refund address", () => {
  assert.equal(hookData(id, StrKey.encodeEd25519PublicKey(key)), hook("00"));
  assert.equal(hookData(id, StrKey.encodeContract(key)), hook("01"));
});

test("hook data refuses anything that could strand the money", () => {
  assert.throws(() => hookData(id.subarray(1), StrKey.encodeContract(key)), /32 bytes/);
  assert.throws(() => hookData(id, "0x2C52c26E717be4788F8307131dA65a7E8a35ccE5"), /Stellar/);
});

test("a free transfer burns exactly what is asked, rounded up to 6 decimals", () => {
  assert.deepEqual(burnAmount(10_000_000n, 0n), { amount: 1_000_000n, maxFee: 0n });
  assert.deepEqual(burnAmount(10_000_001n, 0n), { amount: 1_000_001n, maxFee: 0n });
});

test("the payee is covered after the highest fee, without overcharging", () => {
  for (const feeRate of [1n, 130n, 1_400n, 10_000n]) {
    for (let required = 1n; required < 10n ** 13n; required = required * 7n + 3n) {
      const { amount, maxFee } = burnAmount(required, feeRate);
      const minted = (amount - maxFee) * 10n;
      assert.ok(minted >= required, `${required} at ${feeRate} mints ${minted}`);
      assert.ok(minted - required < 30n, `${required} at ${feeRate} overshoots to ${minted}`);
    }
  }
});

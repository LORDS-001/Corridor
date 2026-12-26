import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { softwarePasskey } from "@corridor/cli/authenticator.ts";
import { formDigest, formMessage, keyProof, toHex } from "@corridor/sdk";
import { encodeAssertion } from "@corridor/sdk/passkey";
import { Keypair } from "@stellar/stellar-sdk";
import { type Payees, provenAccount } from "../src/form.ts";

const ID = "ab".repeat(32);
const NOW = 1_800_000_000;
const payee = Keypair.random();
const passkey = softwarePasskey();
const PASSKEY_ACCOUNT = "CA2FZMCLHISWQKSQB3WLB3KVB5MTKXEBBDMWMFDWTTSCBA2R7KU7DOQL";
const payees: Payees = {
  payoutAccount: (wallet) => `payout of ${wallet}`,
  passkeyOf: async (account) => (account === PASSKEY_ACCOUNT ? passkey.publicKey : undefined),
};
const proven = (body: Record<string, unknown>, id = ID) =>
  provenAccount(id, body, payees, NOW + 10);

const passkeyProof = (id = ID, at = NOW, key = passkey) => ({
  account: PASSKEY_ACCOUNT,
  at,
  assertion: toHex(encodeAssertion(key.assert(formDigest(id, at)))),
});

test("a wallet key's own signature proves its payout account", async () => {
  assert.equal(await proven(keyProof(ID, payee, NOW)), `payout of ${payee.publicKey()}`);
});

test("so does a wallet's SEP-53 signature of the same message", async () => {
  const digest = createHash("sha256")
    .update(`Stellar Signed Message:\n${formMessage(ID, NOW)}`)
    .digest();
  const signature = Buffer.from(payee.sign(digest)).toString("hex");
  assert.equal(
    await proven({ wallet: payee.publicKey(), at: NOW, signature }),
    `payout of ${payee.publicKey()}`,
  );
});

test("a passkey that owns the account proves it", async () => {
  assert.equal(await proven(passkeyProof()), PASSKEY_ACCOUNT);
});

test("anything else is refused", async () => {
  const other = Keypair.random();
  const cases: [string, Record<string, unknown>, RegExp][] = [
    [
      "someone else signed",
      { ...keyProof(ID, other, NOW), wallet: payee.publicKey() },
      /Only the payee/,
    ],
    ["another request", keyProof("cd".repeat(32), payee, NOW), /Only the payee/],
    ["an old signature", keyProof(ID, payee, NOW - 600), /time now/],
    ["no wallet", { ...keyProof(ID, payee, NOW), wallet: "nobody" }, /Stellar account/],
    ["a short signature", { ...keyProof(ID, payee, NOW), signature: "00" }, /64 bytes/],
    ["another passkey", passkeyProof(ID, NOW, softwarePasskey()), /Only the payee/],
    ["a passkey for another request", passkeyProof("cd".repeat(32)), /Only the payee/],
    [
      "no passkey owns it",
      { ...passkeyProof(), account: `C${"A".repeat(55)}` },
      /payout account|Only/,
    ],
    ["not an assertion", { ...passkeyProof(), assertion: "00" }, /not a passkey/],
  ];
  for (const [name, body, reason] of cases) {
    await assert.rejects(proven(body), reason, name);
  }
});

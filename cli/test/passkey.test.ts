import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { test } from "node:test";
import { Corridor } from "@corridor/sdk";
import { compactSignature, passkeySalt, rawPublicKey } from "@corridor/sdk/passkey";
import {
  Account,
  Keypair,
  Networks,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { softwarePasskey } from "../src/authenticator.ts";
import { loadDeployment } from "../src/stellar.ts";

const HALF_ORDER = "7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8";

test("signatures become 64 bytes with a low s, and stay valid", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  // About half of all signatures need their `s` flipped, and some have short numbers.
  for (let i = 0; i < 200; i++) {
    const data = Buffer.from(`message ${i}`);
    const compact = compactSignature(sign("sha256", data, privateKey));
    assert.equal(compact.length, 64);
    assert.ok(Buffer.from(compact.subarray(32)).toString("hex") <= HALF_ORDER);
    assert.ok(verify("sha256", data, { key: publicKey, dsaEncoding: "ieee-p1363" }, compact));
  }
});

test("anything that is not a signature is refused", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const der = new Uint8Array(sign("sha256", Buffer.from("x"), privateKey));
  const zero = Uint8Array.of(0x30, 6, 2, 1, 0, 2, 1, 1);
  for (const bad of [new Uint8Array(), der.subarray(1), der.subarray(0, -1), zero]) {
    assert.throws(() => compactSignature(bad), /not a P-256 signature/);
  }
});

test("a passkey signs the exact call it is shown", async () => {
  const passkey = softwarePasskey();
  const digest = new Uint8Array(32).fill(5);
  const signed = scValToNative(xdr.ScVal.fromXDR(await passkey.sign(digest)));
  assert.deepEqual(Object.keys(signed), ["authenticator_data", "client_data", "signature"]);
  const client = JSON.parse(Buffer.from(signed.client_data).toString());
  assert.equal(client.challenge, Buffer.from(digest).toString("base64url"));
  assert.equal(client.type, "webauthn.get");
});

test("keys are read from the form that browsers return", () => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
  const { x, y } = createPublicKey(publicKey.export({ type: "spki", format: "pem" })).export({
    format: "jwk",
  });
  const expected = Buffer.concat([
    Buffer.of(4),
    Buffer.from(x!, "base64url"),
    Buffer.from(y!, "base64url"),
  ]);
  assert.deepEqual(Buffer.from(rawPublicKey(spki)), expected);
  assert.throws(() => rawPublicKey(spki.subarray(1)), /not a P-256 public key/);
});

test("each passkey has its own account on each router", () => {
  const [a, b] = [1, 2].map((n) => new Uint8Array(32).fill(n));
  const salts = [passkeySalt(a, "R1"), passkeySalt(b, "R1"), passkeySalt(a, "R2")];
  assert.equal(new Set(salts.map((s) => Buffer.from(s).toString("hex"))).size, 3);
});

test("a service that creates an account for someone else is caught", async (t) => {
  const corridor = new Corridor({ deployment: loadDeployment(), serviceUrl: "http://service" });
  const [sponsor, cashoutKey] = [Keypair.random(), Keypair.random()].map((k) => k.publicKey());
  const [mine, theirs] = [softwarePasskey(), softwarePasskey()];
  t.mock.method(globalThis, "fetch", async (url: string) =>
    Response.json(
      url.endsWith("/v1/config")
        ? { router: corridor.router, sponsor, cashoutKey }
        : { hash: "00".repeat(32) },
    ),
  );
  /** Puts a transaction on the "ledger" that creates an account for `publicKey`. */
  const ledgerHas = (publicKey: Uint8Array) => {
    const tx = new TransactionBuilder(new Account(sponsor, "1"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        corridor.passkeyAccountOperation({ sponsor, cashoutKey, credentialId: mine.id, publicKey }),
      )
      .setTimeout(60)
      .build();
    const landed = { status: "SUCCESS", envelopeXdr: tx.toEnvelope() };
    Object.assign(corridor.network.server, { pollTransaction: async () => landed });
  };

  ledgerHas(mine.publicKey);
  const { account } = await corridor.createPasskeyAccount(mine.id, mine.publicKey);
  assert.match(account, /^C/);

  ledgerHas(theirs.publicKey);
  await assert.rejects(
    corridor.createPasskeyAccount(mine.id, mine.publicKey),
    /another account than the one asked for/,
  );
});

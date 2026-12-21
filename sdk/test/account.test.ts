import assert from "node:assert/strict";
import { test } from "node:test";
import { Address, hash, Keypair, Networks, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";
import {
  type AccountSigner,
  contractAddress,
  isFor,
  RULE,
  signEntry,
  walletSalt,
} from "../src/account.ts";
import { fromHex, requestId, toHex } from "../src/index.ts";

const contractId = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const [account, router, verifier] = [1, 2, 3].map(contractId);
const key = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(7));

const entry = new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: new Address(account).toScAddress(),
      nonce: 5n,
      signatureExpirationLedger: 0,
      signature: xdr.ScVal.scvVoid(),
    }),
  ),
  rootInvocation: new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(router).toScAddress(),
        functionName: "mark_held",
        args: [nativeToScVal(new Uint8Array(32))],
      }),
    ),
    subInvocations: [],
  }),
});
const sign = (signer: AccountSigner) => signEntry(entry, signer, 100, Networks.TESTNET);

test("a key signs one entry, valid until the given ledger", async () => {
  const [signed, ...rest] = await sign({ account, rule: RULE.cashout, verifier, key });
  assert.equal(rest.length, 0);
  assert.ok(isFor(signed, account));
  assert.ok(!isFor(signed, router));
  assert.equal(signed.credentials.type, "sorobanCredentialsAddress");
  const { address } = signed.credentials as { address: xdr.SorobanAddressCredentials };
  assert.equal(address.signatureExpirationLedger, 100);
});

test("a wallet approves through a second entry that its transaction covers", async () => {
  const wallet = key.publicKey();
  const [, approval, ...rest] = await sign({ account, rule: RULE.owner, wallet });
  assert.equal(rest.length, 0);
  assert.equal(approval.credentials.type, "sorobanCredentialsSourceAccount");
  const fn = approval.rootInvocation.function;
  assert.ok(fn.type === "sorobanAuthorizedFunctionTypeContractFn");
  assert.equal(Address.fromScAddress(fn.contractFn.contractAddress).toString(), account);
  assert.equal(fn.contractFn.functionName.toString(), "__check_auth");
});

test("payout addresses depend on the wallet and the router", () => {
  const [a, b] = [1, 2].map((n) =>
    Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(n)).publicKey(),
  );
  const at = (wallet: string, r: string) =>
    contractAddress(wallet, walletSalt(wallet, r), Networks.TESTNET);
  assert.equal(at(a, router), at(a, router));
  assert.equal(new Set([at(a, router), at(b, router), at(a, account)]).size, 3);
  assert.ok(StrKey.isValidContract(at(a, router)));
});

test("request IDs match one the live router assigned", () => {
  // Request 0 of a payout account on the testnet router, seen in transaction
  // 0c8981b103bec26213a9347b11e5267ff28f6e894dde0b12a3a48a10dea17deb.
  const live = {
    router: "CBLIYTQUN6U3ULQTSFZDIEI4DXZO5YBENESO4QFDVODYYVY4DVJKBUJM",
    payee: "CBYPBDKXMV6DGON6CROGD3TLYFYJ4WXF554M6E5WNO7NTF3ZUDZDZXFW",
    id: "505d1686ef4072dc3a38a9d07f81a2108e80a3286035f85991c5e110f21ffbcf",
  };
  assert.equal(requestId(live.router, live.payee, 0n), live.id);
});

test("hex round-trips, and rejects anything else", () => {
  const bytes = hash(new Uint8Array(3));
  assert.deepEqual(fromHex(toHex(bytes)), new Uint8Array(bytes));
  assert.deepEqual(fromHex("0xff00"), Uint8Array.of(255, 0));
  for (const bad of ["abc", "zz", "0x1"]) assert.throws(() => fromHex(bad), /hex/);
});

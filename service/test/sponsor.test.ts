import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  StrKey,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { accountOf } from "../src/sponsor.ts";

const [router, usdc, account, other] = [1, 2, 3, 4].map((n) =>
  StrKey.encodeContract(new Uint8Array(32).fill(n)),
);
const sponsor = Keypair.random().publicKey();
const allowed = { [router]: ["create_request"], [usdc]: ["transfer"] };

const invocation = (contract: string, method: string) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(contract).toScAddress(),
    functionName: method,
    args: [],
  });
const approve = (credentials: xdr.SorobanCredentials) =>
  new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        invocation(router, "create_request"),
      ),
      subInvocations: [],
    }),
  });
const by = (who: string) =>
  approve(
    xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(who).toScAddress(),
        nonce: 1n,
        signatureExpirationLedger: 1,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
  );
const asSource = approve(xdr.SorobanCredentials.sorobanCredentialsSourceAccount());

const call = (contract: string, method: string, ...auth: xdr.SorobanAuthorizationEntry[]) =>
  Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(invocation(contract, method)),
    auth,
  });
function transaction(...operations: xdr.Operation[]): Transaction {
  const builder = new TransactionBuilder(new Account(sponsor, "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  }).setTimeout(60);
  for (const op of operations) builder.addOperation(op);
  return builder.build();
}

test("a listed call that a payout account approved is sponsored", () => {
  const tx = transaction(call(router, "create_request", by(account)));
  assert.equal(accountOf(tx, allowed), account);
});

test("the sponsor's own account can never be used", () => {
  for (const auth of [[], [asSource], [by(account), asSource], [by(sponsor)]]) {
    const tx = transaction(call(usdc, "transfer", ...auth));
    assert.throws(() => accountOf(tx, allowed), /approved by one payout account/);
  }
});

test("nothing else is sponsored", () => {
  const refused = [
    transaction(call(router, "set_paused", by(account))),
    transaction(call(other, "create_request", by(account))),
  ];
  for (const tx of refused) assert.throws(() => accountOf(tx, allowed), /not sponsored/);

  const create = call(router, "create_request", by(account));
  const payment = Operation.bumpSequence({ bumpTo: "9" });
  for (const tx of [
    transaction(create, create),
    transaction(payment),
    transaction(create, payment),
  ])
    assert.throws(() => accountOf(tx, allowed), /single contract call/);
});

// Signing for payee smart accounts (OpenZeppelin smart accounts).
//
// Each authorization entry for the account carries an AuthPayload: which
// context rule covers each call, and an ed25519 signature over
// sha256(XDR of { account, context_rule_ids, signature_payload }).
import {
  Address,
  Contract,
  type Keypair,
  Operation,
  type Transaction,
  TransactionBuilder,
  buildAuthorizationEntryPreimage,
  hash,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { type Client, passphrase, server, submit } from "./stellar.ts";

/** Rule 0 is the payee's own key, rule 1 the cash-out key (see payee_account). */
export const RULE = { owner: 0, cashout: 1 } as const;

export interface AccountSigner {
  /** The smart account (C...). */
  account: string;
  /** The ed25519 verifier contract the signer is registered with. */
  verifier: string;
  key: Keypair;
  rule: number;
}

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const entry = (key: xdr.ScVal, val: xdr.ScVal) => new xdr.ScMapEntry({ key, val });


/** `Signer::External(verifier, public key)` as the account stores it. */
export const signerScVal = (verifier: string, key: Keypair) =>
  xdr.ScVal.scvVec([
    sym("External"),
    new Address(verifier).toScVal(),
    xdr.ScVal.scvBytes(key.rawPublicKey()),
  ]);

/** Every call in an entry's tree is one auth context in `__check_auth`. */
const countCalls = (inv: xdr.SorobanAuthorizedInvocation): number =>
  1 + inv.subInvocations.reduce((n, sub) => n + countCalls(sub), 0);

function getAddressCredentials(c: xdr.SorobanCredentials) {
  if (c.type === "sorobanCredentialsAddress") return c.address;
  if (c.type === "sorobanCredentialsAddressV2") return c.addressV2;
  if (c.type === "sorobanCredentialsAddressWithDelegates") return c.addressWithDelegates.addressCredentials;
  return undefined;
}

/** Signs one authorization entry for the smart account. */
export function signEntry(
  authEntry: xdr.SorobanAuthorizationEntry,
  signer: AccountSigner,
  validUntil: number,
): xdr.SorobanAuthorizationEntry {
  const credentials = getAddressCredentials(authEntry.credentials);
  if (!credentials) throw new Error("not an address authorization entry");
  const invocation = authEntry.rootInvocation;
  // Newer credential types also bind the account's address into the payload.
  const payload = hash(
    buildAuthorizationEntryPreimage(authEntry, validUntil, passphrase).toXDR(),
  );
  const ruleIds = xdr.ScVal.scvVec(
    Array.from({ length: countCalls(invocation) }, () =>
      nativeToScVal(signer.rule, { type: "u32" }),
    ),
  );
  // Struct fields are encoded as a map sorted by name.
  const preimage = xdr.ScVal.scvMap([
    entry(sym("account"), new Address(signer.account).toScVal()),
    entry(sym("context_rule_ids"), ruleIds),
    entry(sym("signature_payload"), xdr.ScVal.scvBytes(payload)),
  ]);
  const signature = signer.key.sign(hash(preimage.toXDR()));
  const authPayload = xdr.ScVal.scvMap([
    entry(sym("context_rule_ids"), ruleIds),
    entry(
      sym("signers"),
      xdr.ScVal.scvMap([
        entry(signerScVal(signer.verifier, signer.key), xdr.ScVal.scvBytes(signature)),
      ]),
    ),
  ]);
  const signed = new xdr.SorobanAddressCredentials({
    address: credentials.address,
    nonce: credentials.nonce,
    signatureExpirationLedger: validUntil,
    signature: authPayload,
  });
  const kind = authEntry.credentials.type;
  if (kind !== "sorobanCredentialsAddress" && kind !== "sorobanCredentialsAddressV2") {
    throw new Error(`cannot sign ${kind} credentials`);
  }
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      kind === "sorobanCredentialsAddress"
        ? xdr.SorobanCredentials.sorobanCredentialsAddress(signed)
        : xdr.SorobanCredentials.sorobanCredentialsAddressV2(signed),
    rootInvocation: invocation,
  });
}

export const isFor = (authEntry: xdr.SorobanAuthorizationEntry, account: string) => {
  const credentials = getAddressCredentials(authEntry.credentials);
  return !!credentials && Address.fromScAddress(credentials.address).toString() === account;
};

/** Named arguments for the contract spec, or ScVals when the spec is too narrow. */
export type Args = Record<string, unknown> | xdr.ScVal[];

/**
 * Builds a call that the smart account authorizes, with `feePayer` as the
 * transaction source. Returns it ready to submit, or the simulation error.
 */
export async function buildAsAccount(
  client: Client,
  method: string,
  args: Args,
  signer: AccountSigner,
  feePayer: Keypair,
): Promise<Transaction> {
  const call = new Contract(client.options.contractId).call(
    method,
    ...(Array.isArray(args) ? args : client.spec.funcArgsToScVals(method, args)),
  );
  const source = await server.getAccount(feePayer.publicKey());
  const draft = new TransactionBuilder(source, { fee: "1000000", networkPassphrase: passphrase })
    .addOperation(call)
    .setTimeout(300)
    .build();
  const recorded = await server.simulateTransaction(draft);
  if (rpc.Api.isSimulationError(recorded)) throw new Error(recorded.error.split("\n")[0]);

  const validUntil = (await server.getLatestLedger()).sequence + 60;
  const auth = (recorded.result?.auth ?? []).map((e) =>
    isFor(e, signer.account) ? signEntry(e, signer, validUntil) : e,
  );
  const op = draft.operations[0] as Operation.InvokeHostFunction;
  const signed = TransactionBuilder.cloneFrom(draft)
    .clearOperations()
    .addOperation(Operation.invokeHostFunction({ func: op.func, auth }))
    .build();
  // Simulating again runs __check_auth, so resources include the policy.
  return server.prepareTransaction(signed);
}

/** Calls a contract as the smart account and requires success. */
export async function callAsAccount<T = unknown>(
  client: Client,
  method: string,
  args: Args,
  signer: AccountSigner,
  feePayer: Keypair,
): Promise<{ hash: string; value: T }> {
  const tx = await buildAsAccount(client, method, args, signer, feePayer);
  const { hash: txHash, result } = await submit(tx, feePayer);
  if (result.status !== "SUCCESS") throw new Error(`${method} failed in transaction ${txHash}`);
  const value = result.returnValue
    ? (client.spec.funcResToNative(method, result.returnValue) as T)
    : (undefined as T);
  return { hash: txHash, value };
}

/**
 * Swaps new arguments into a prepared account call and signs again, keeping
 * its footprint and fees. For the attack lab: a call the account's policy
 * refuses cannot be simulated, so it starts from one it accepts.
 */
export function withArgs(prepared: Transaction, args: xdr.ScVal[], signer: AccountSigner) {
  const op = prepared.operations[0] as Operation.InvokeHostFunction;
  if (op.func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a contract call");
  const call = new xdr.InvokeContractArgs({
    contractAddress: op.func.invokeContract.contractAddress,
    functionName: op.func.invokeContract.functionName,
    args,
  });
  const auth = (op.auth ?? []).map((e) => {
    if (!isFor(e, signer.account)) return e;
    const changed = new xdr.SorobanAuthorizationEntry({
      credentials: e.credentials,
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
        subInvocations: e.rootInvocation.subInvocations,
      }),
    });
    const expiry = getAddressCredentials(e.credentials)?.signatureExpirationLedger ?? 0;
    return signEntry(changed, signer, expiry);
  });
  // cloneFrom misses the footprint under the new XDR names, so copy it here.
  const envelope = prepared.toEnvelope();
  const ext = envelope.type === "envelopeTypeTx" ? envelope.value.tx.ext : undefined;
  if (!ext || ext.type === "v0") throw new Error("the call has no footprint");
  return TransactionBuilder.cloneFrom(prepared, { fee: "100000" })
    .setSorobanData(ext.value)
    .clearOperations()
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(call),
        auth,
      }),
    )
    .build();
}

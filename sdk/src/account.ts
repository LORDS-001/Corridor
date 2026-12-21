// Payee smart accounts (OpenZeppelin smart accounts, see contracts/payee_account).
//
// The payee owns the account through rule 0, with a normal Stellar wallet, a
// passkey or an ed25519 key. Corridor's cash-out key acts through rule 1, where
// cashout_policy limits it to sending a paid request's USDC to its anchor.
import {
  Address,
  buildAuthorizationEntryPreimage,
  Contract,
  hash,
  type Keypair,
  nativeToScVal,
  Operation,
  rpc,
  StrKey,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { concat, fromHex, utf8 } from "./bytes.ts";
import type { Network } from "./network.ts";

export const RULE = { owner: 0, cashout: 1 } as const;

/** A passkey. The device asks its owner before each signature. */
export interface PasskeySigner {
  /** The uncompressed P-256 key, 65 bytes. */
  publicKey: Uint8Array;
  /** Signs a digest. Resolves to what webauthn_verifier reads (see passkey.ts). */
  sign(digest: Uint8Array): Promise<Uint8Array>;
}

/** Who signs for a smart account, and under which of its rules. */
export type AccountSigner = {
  /** The smart account (C...). */
  account: string;
  rule: number;
} & (
  | { /** The verifier contract the key is registered with. */ verifier: string; key: Keypair }
  | { /** The wallet (G...). It must also be the transaction's source. */ wallet: string }
  | { /** The verifier contract for passkeys. */ verifier: string; passkey: PasskeySigner }
);

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const address = (id: string) => new Address(id).toScVal();
/** Structs are encoded as maps sorted by field name. */
export const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: sym(name), val: fields[name] })),
  );

/** `Signer::External`: a key of any kind, checked by a verifier contract. */
export const externalSigner = (verifier: string, publicKey: Uint8Array) =>
  xdr.ScVal.scvVec([sym("External"), address(verifier), xdr.ScVal.scvBytes(publicKey)]);

/** `Signer::Delegated`: any Stellar address, checked by the network itself. */
export const delegatedSigner = (wallet: string) =>
  xdr.ScVal.scvVec([sym("Delegated"), address(wallet)]);

// ---------- signing ----------

/** Every call in an entry's tree is one auth context in `__check_auth`. */
const countCalls = (inv: xdr.SorobanAuthorizedInvocation): number =>
  1 + inv.subInvocations.reduce((n, sub) => n + countCalls(sub), 0);

function addressCredentials(c: xdr.SorobanCredentials) {
  if (c.type === "sorobanCredentialsAddress") return c.address;
  if (c.type === "sorobanCredentialsAddressV2") return c.addressV2;
  return undefined;
}

export const isFor = (entry: xdr.SorobanAuthorizationEntry, account: string) => {
  const credentials = addressCredentials(entry.credentials);
  return !!credentials && Address.fromScAddress(credentials.address).toString() === account;
};

/** The signer as the account knows it, and its signature. */
async function sign(
  signer: AccountSigner,
  digest: Uint8Array,
): Promise<[id: xdr.ScVal, signature: Uint8Array]> {
  // The network asks the wallet itself, so there is nothing to sign here.
  if ("wallet" in signer) return [delegatedSigner(signer.wallet), new Uint8Array()];
  if ("passkey" in signer) {
    const { publicKey, sign } = signer.passkey;
    return [externalSigner(signer.verifier, publicKey), await sign(digest)];
  }
  return [externalSigner(signer.verifier, signer.key.rawPublicKey()), signer.key.sign(digest)];
}

/** Signs the smart account's entries and leaves the others as they are. */
export async function signEntries(
  entries: xdr.SorobanAuthorizationEntry[],
  signer: AccountSigner,
  validUntil: number,
  passphrase: string,
): Promise<xdr.SorobanAuthorizationEntry[]> {
  const signed: xdr.SorobanAuthorizationEntry[] = [];
  // One at a time: a device shows one passkey prompt at once.
  for (const entry of entries) {
    const ours = isFor(entry, signer.account);
    signed.push(...(ours ? await signEntry(entry, signer, validUntil, passphrase) : [entry]));
  }
  return signed;
}

/**
 * Signs an authorization entry of the smart account. Returns every entry the
 * transaction needs for it: a wallet's approval is a second entry.
 */
export async function signEntry(
  entry: xdr.SorobanAuthorizationEntry,
  signer: AccountSigner,
  validUntil: number,
  passphrase: string,
): Promise<xdr.SorobanAuthorizationEntry[]> {
  const credentials = addressCredentials(entry.credentials);
  if (!credentials) throw new Error(`cannot sign ${entry.credentials.type} credentials`);
  const ruleIds = xdr.ScVal.scvVec(
    Array.from({ length: countCalls(entry.rootInvocation) }, () =>
      nativeToScVal(signer.rule, { type: "u32" }),
    ),
  );
  // Newer credential types also bind the account's address into the payload.
  const payload = hash(buildAuthorizationEntryPreimage(entry, validUntil, passphrase).toXDR());
  // `AuthDigestPreimage`, which every signer commits to.
  const preimage = struct({
    account: address(signer.account),
    context_rule_ids: ruleIds,
    signature_payload: xdr.ScVal.scvBytes(payload),
  });

  const [id, signature] = await sign(signer, hash(preimage.toXDR()));
  const signed = new xdr.SorobanAddressCredentials({
    address: credentials.address,
    nonce: credentials.nonce,
    signatureExpirationLedger: validUntil,
    signature: struct({
      context_rule_ids: ruleIds,
      signers: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: id, val: xdr.ScVal.scvBytes(signature) }),
      ]),
    }),
  });
  const entries = [
    new xdr.SorobanAuthorizationEntry({
      credentials:
        entry.credentials.type === "sorobanCredentialsAddress"
          ? xdr.SorobanCredentials.sorobanCredentialsAddress(signed)
          : xdr.SorobanCredentials.sorobanCredentialsAddressV2(signed),
      rootInvocation: entry.rootInvocation,
    }),
  ];
  if ("wallet" in signer) {
    // The account asks the wallet to approve the preimage from inside
    // `__check_auth`. Signing the transaction as its source approves this.
    const approval = new xdr.InvokeContractArgs({
      contractAddress: new Address(signer.account).toScAddress(),
      functionName: "__check_auth",
      args: [preimage],
    });
    entries.push(
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(approval),
          subInvocations: [],
        }),
      }),
    );
  }
  return entries;
}

/**
 * Builds a contract call that the smart account authorizes. `source` pays the
 * fee and still has to sign the transaction.
 */
export async function buildAsAccount(
  { server, passphrase }: Network,
  call: { contract: string; method: string; args: xdr.ScVal[] },
  signer: AccountSigner,
  source: string,
): Promise<Transaction> {
  const draft = new TransactionBuilder(await server.getAccount(source), {
    fee: "1000000",
    networkPassphrase: passphrase,
  })
    .addOperation(new Contract(call.contract).call(call.method, ...call.args))
    .setTimeout(300)
    .build();
  const recorded = await server.simulateTransaction(draft);
  if (rpc.Api.isSimulationError(recorded)) throw new Error(recorded.error.split("\n")[0]);

  // Wallets make people read before they sign, so leave about ten minutes.
  const validUntil = (await server.getLatestLedger()).sequence + 120;
  const auth = await signEntries(recorded.result?.auth ?? [], signer, validUntil, passphrase);
  const { func } = draft.operations[0] as Operation.InvokeHostFunction;
  const signed = TransactionBuilder.cloneFrom(draft)
    .clearOperations()
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .build();
  // Simulating again runs __check_auth, so resources include the policy.
  return server.prepareTransaction(signed);
}

/**
 * Swaps new arguments into a prepared account call and signs again, keeping
 * its footprint and fees. For the attack lab: a call the account's policy
 * refuses cannot be simulated, so it starts from one it accepts.
 */
export async function withArgs(
  prepared: Transaction,
  args: xdr.ScVal[],
  signer: AccountSigner,
  passphrase: string,
): Promise<Transaction> {
  const op = prepared.operations[0] as Operation.InvokeHostFunction;
  if (op.func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a contract call");
  const { contractAddress, functionName } = op.func.invokeContract;
  const call = new xdr.InvokeContractArgs({ contractAddress, functionName, args });
  const auth: xdr.SorobanAuthorizationEntry[] = [];
  for (const entry of op.auth ?? []) {
    const expiry = addressCredentials(entry.credentials)?.signatureExpirationLedger;
    if (expiry === undefined || !isFor(entry, signer.account)) {
      auth.push(entry);
      continue;
    }
    const changed = new xdr.SorobanAuthorizationEntry({
      credentials: entry.credentials,
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
        subInvocations: entry.rootInvocation.subInvocations,
      }),
    });
    auth.push(...(await signEntry(changed, signer, expiry, passphrase)));
  }
  // cloneFrom drops the footprint, so copy it here.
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

// ---------- creating ----------

export interface AccountSetup {
  wasmHash: string;
  /** Who controls the account: `externalSigner(...)` or `delegatedSigner(...)`. */
  owner: xdr.ScVal;
  /** Corridor's cash-out key: `externalSigner(...)`. */
  cashout: xdr.ScVal;
  policy: string;
  router: string;
  usdc: string;
  /** Anchor sign-in contracts the cash-out key may use. */
  webAuth: string[];
}

/** The operation that deploys a payee account from `deployer`. */
export const createAccountOperation = (deployer: string, salt: Uint8Array, setup: AccountSetup) =>
  Operation.createCustomContract({
    address: new Address(deployer),
    wasmHash: fromHex(setup.wasmHash),
    salt,
    constructorArgs: [
      xdr.ScVal.scvVec([setup.owner]),
      xdr.ScVal.scvVec([setup.cashout]),
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: address(setup.policy),
          val: struct({
            router: address(setup.router),
            usdc: address(setup.usdc),
            web_auth: xdr.ScVal.scvVec(setup.webAuth.map(address)),
          }),
        }),
      ]),
    ],
  });

/** Ties a wallet to one payout account per router, so it needs no lookup. */
export const walletSalt = (wallet: string, router: string) =>
  hash(concat(utf8("corridor payout account"), utf8(wallet), utf8(router)));

/** Where `deployer` creates a contract with `salt`. */
export function contractAddress(deployer: string, salt: Uint8Array, passphrase: string): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(utf8(passphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(deployer).toScAddress(),
          salt,
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

// Pays network fees for payees who sign with a passkey and hold no XLM.
//
// It can only pay. A passkey approves what its account does, and the network
// checks that. The rules here keep strangers from spending the fees on
// anything else, or from using the sponsor's own account.
import { type Corridor, submit, TransactionFailed } from "@corridor/sdk";
import {
  Address,
  type Keypair,
  Operation,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { BadRequest } from "./http.ts";

/** Transactions per hour, over all payees. */
const HOURLY = 60;
/** 5 XLM, in stroops. Creating an account takes about a tenth of it. */
const MAX_FEE = 50_000_000;
const HOUR = 3_600_000;

type Invocation = Operation.InvokeHostFunction;

/**
 * The smart account a call acts for. Refuses everything but one call to a
 * listed function, approved by one contract account and nobody else.
 */
export function accountOf(tx: Transaction, allowed: Record<string, string[]>): string {
  const [op, ...rest] = tx.operations;
  if (op?.type !== "invokeHostFunction" || rest.length || op.source) {
    throw new BadRequest("Only a single contract call can be sponsored");
  }
  const { func, auth = [] } = op as Invocation;
  if (func.type !== "hostFunctionTypeInvokeContract") {
    throw new BadRequest("Only a contract call can be sponsored");
  }
  const { contractAddress, functionName } = func.invokeContract;
  const callee = Address.fromScAddress(contractAddress).toString();
  if (!allowed[callee]?.includes(functionName.toString())) {
    throw new BadRequest("This call is not sponsored");
  }
  // An entry with source-account credentials would act as the sponsor itself.
  // Without any entry, preparing the transaction could add one.
  const [entry, ...others] = auth;
  const credentials = entry && addressOf(entry.credentials);
  if (!credentials || others.length || !credentials.startsWith("C")) {
    throw new BadRequest("The call must be approved by one payout account");
  }
  return credentials;
}

function addressOf(c: xdr.SorobanCredentials): string | undefined {
  if (c.type === "sorobanCredentialsAddress") {
    return Address.fromScAddress(c.address.address).toString();
  }
  if (c.type === "sorobanCredentialsAddressV2") {
    return Address.fromScAddress(c.addressV2.address).toString();
  }
  return undefined;
}

export class Sponsor {
  readonly #corridor: Corridor;
  readonly #key: Keypair;
  readonly #cashoutKey: string;
  #recent: number[] = [];
  /** An account can have only one transaction in flight. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(corridor: Corridor, key: Keypair, cashoutKey: string) {
    this.#corridor = corridor;
    this.#key = key;
    this.#cashoutKey = cashoutKey;
  }

  /** Creates the payout account that a new passkey owns. */
  createAccount(credentialId: Uint8Array, publicKey: Uint8Array): Promise<{ hash: string }> {
    if (credentialId.length < 16 || credentialId.length > 1023) {
      throw new BadRequest("`credential_id` must be 16 to 1023 bytes");
    }
    if (publicKey.length !== 65 || publicKey[0] !== 4) {
      throw new BadRequest("`public_key` must be an uncompressed P-256 key");
    }
    const sponsor = this.#key.publicKey();
    return this.#send(
      this.#corridor.passkeyAccountOperation({
        sponsor,
        cashoutKey: this.#cashoutKey,
        credentialId,
        publicKey,
      }),
    );
  }

  /** Sends a call that a passkey account has already approved. */
  async sponsor(encoded: string): Promise<{ hash: string }> {
    const corridor = this.#corridor;
    const { contracts, external } = corridor.deployment;
    const tx = this.#parse(encoded);
    const account = accountOf(tx, {
      [corridor.router]: ["create_request", "cancel"],
      [external.usdc]: ["transfer"],
    });
    // Only our own account code, so that approving the call cannot do anything else.
    if ((await corridor.wasmHash(account)) !== contracts.demoPayeeAccount.wasmHash) {
      throw new BadRequest("The call must be approved by a Corridor payout account");
    }
    const { func, auth } = tx.operations[0] as Invocation;
    return this.#send(Operation.invokeHostFunction({ func, auth }));
  }

  #parse(encoded: string): Transaction {
    try {
      const tx = TransactionBuilder.fromXDR(encoded, this.#corridor.network.passphrase);
      if ("operations" in tx) return tx as Transaction;
    } catch {
      // reported below
    }
    throw new BadRequest("`xdr` must be a transaction");
  }

  #send(operation: xdr.Operation): Promise<{ hash: string }> {
    const now = Date.now();
    this.#recent = this.#recent.filter((at) => at > now - HOUR);
    if (this.#recent.length >= HOURLY) {
      throw new BadRequest("Too many sponsored transactions. Try again within the hour.", 429);
    }
    this.#recent.push(now);
    const work = async () => {
      const { network } = this.#corridor;
      const source = await network.server.getAccount(this.#key.publicKey());
      const draft = new TransactionBuilder(source, {
        fee: "100000",
        networkPassphrase: network.passphrase,
      })
        .addOperation(operation)
        .setTimeout(60)
        .build();
      const tx = await network.server.prepareTransaction(draft).catch((e) => {
        throw new BadRequest(
          `The network refused it: ${String(e.message ?? e).split("\n")[0]}`,
          409,
        );
      });
      if (Number(tx.fee) > MAX_FEE) throw new BadRequest("This call costs too much to sponsor");
      tx.sign(this.#key);
      try {
        return { hash: (await submit(network, tx)).hash };
      } catch (e) {
        if (e instanceof TransactionFailed) throw new BadRequest(e.message, 409);
        throw e;
      }
    };
    const result = this.#last.then(work, work);
    this.#last = result;
    return result;
  }
}

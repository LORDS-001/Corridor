// How the attack lab builds bad transactions and checks why they failed.
//
// A wallet would refuse to send these, because they fail in simulation. So each
// attack simulates a valid call, then either changes the world underneath it or
// edits the call itself, and submits it anyway.
import {
  Contract,
  type Keypair,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
  TransactionBuilder,
  nativeToScVal,
  type rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { type Attested, nonceOf } from "./cctp.ts";
import {
  type Client,
  type Deployment,
  ONE,
  hex,
  loadDeployment,
  passphrase,
  server,
  submit,
  updateDeployment,
} from "./stellar.ts";

const d = loadDeployment();

// ---------- bad transactions ----------

/** Replaces raw values everywhere in a transaction, including its footprint. */
export function edit(tx: Transaction, from: string, to: string): Transaction {
  const raw = Buffer.from(tx.toXDR(), "base64").toString("hex");
  if (!raw.includes(from)) throw new Error("nothing to edit in the transaction");
  const edited = Buffer.from(raw.replaceAll(from, to), "hex").toString("base64");
  return TransactionBuilder.fromXDR(edited, passphrase) as Transaction;
}
export const i128 = (v: bigint) => v.toString(16).padStart(32, "0");
export const contractKey = (id: string) => hex(StrKey.decodeContract(id));

/**
 * A `settle_cctp` call that fails from the start, so it cannot be simulated.
 * Lists by hand the storage the router reads before it refuses the message.
 */
export async function forceSettle(from: Keypair, { message, attestation }: Attested) {
  const router = new Contract(d.contracts.router.id);
  const code = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(d.contracts.router.wasmHash, "hex") }),
  );
  const used = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: router.address().toScAddress(),
      key: xdr.ScVal.scvVec([
        nativeToScVal("CctpUsed", { type: "symbol" }),
        nativeToScVal(nonceOf(message)),
      ]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
  const source = await server.getAccount(from.publicKey());
  return new TransactionBuilder(source, { fee: "100000", networkPassphrase: passphrase })
    .addOperation(router.call("settle_cctp", nativeToScVal(message), nativeToScVal(attestation)))
    .setSorobanData(
      new SorobanDataBuilder()
        .setReadOnly([router.getFootprint(), code, used])
        .setResources(20_000_000, 100_000, 0)
        .setResourceFee(ONE / 5n)
        .build(),
    )
    .setTimeout(300)
    .build();
}

// ---------- results ----------

type Attack = Deployment["attacks"][number];

/** Saves each result at once, so an interrupted run keeps what it proved. */
export function recordAttack(result: Attack) {
  updateDeployment((latest) => {
    latest.attacks = [...latest.attacks.filter((a) => a.id !== result.id), result].sort(
      (a, b) => +a.id.slice(1) - +b.id.slice(1),
    );
  });
  const outcome = result.code === undefined ? result.error : `${result.error} #${result.code}`;
  console.log(`${result.id.padEnd(5)}${outcome.padEnd(26)}${result.attack}\n     ${result.hash}`);
}

/** The last contract error a contract raised, as recorded on the ledger. */
function contractError(
  result: rpc.Api.GetFailedTransactionResponse,
  contractId: string,
): number | undefined {
  const raised = (result.diagnosticEventsXdr ?? [])
    .map(({ event }) => event)
    .filter((e) => e.contractId && StrKey.encodeContract(e.contractId.toBytes()) === contractId)
    .map((e) => e.body.v0.topics.map((topic) => scValToNative(topic)))
    .filter(([kind, error]) => kind === "error" && error.type === "contract");
  return raised.at(-1)?.[1].code;
}

/** Submits an attack and requires that `by` refused it with the `expected` error. */
export async function blocked(
  id: string,
  attack: string,
  expected: string,
  tx: Transaction,
  from: Keypair,
  by: Client,
) {
  const { hash, result } = await submit(tx, from);
  if (result.status !== "FAILED") throw new Error(`${id}: ${hash} was not blocked`);
  // Failing is not enough: it must fail for the reason we claim.
  const code = contractError(result, by.options.contractId);
  const error = by.spec.errorCases().find((e) => e.value === code)?.name.toString();
  if (code === undefined || error !== expected) {
    throw new Error(`${id}: expected ${expected}, got ${error ?? code} in ${hash}`);
  }
  recordAttack({ id, attack, error, code, hash });
}

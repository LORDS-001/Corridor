import { Networks, rpc, type Transaction, type xdr } from "@stellar/stellar-sdk";

export interface Network {
  passphrase: string;
  server: rpc.Server;
}

export const testnet = (rpcUrl = "https://soroban-testnet.stellar.org"): Network => ({
  passphrase: Networks.TESTNET,
  server: new rpc.Server(rpcUrl),
});

export class TransactionFailed extends Error {
  readonly hash: string;
  constructor(hash: string) {
    super(`Transaction ${hash} failed. No funds moved.`);
    this.hash = hash;
  }
}

/** Sends a signed transaction and waits until it is on the ledger. */
export async function submit(
  network: Network,
  tx: Transaction,
): Promise<{ hash: string; value?: xdr.ScVal }> {
  const sent = await network.server.sendTransaction(tx);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    const code = sent.errorResult?.result.type ?? "";
    throw new Error(`The network did not accept the transaction: ${sent.status} ${code}`.trim());
  }
  return { hash: sent.hash, value: (await landed(network, sent.hash)).returnValue };
}

/** Waits until a transaction is on the ledger, and requires that it worked. */
export async function landed({ server }: Network, hash: string) {
  const result = await server.pollTransaction(hash, { attempts: 40 });
  if (result.status === "NOT_FOUND") throw new Error(`Transaction ${hash} never landed`);
  if (result.status !== "SUCCESS") throw new TransactionFailed(hash);
  return result;
}

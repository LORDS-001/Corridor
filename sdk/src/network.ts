import { Networks, type Transaction, type xdr, rpc } from "@stellar/stellar-sdk";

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
  { server }: Network,
  tx: Transaction,
): Promise<{ hash: string; value?: xdr.ScVal }> {
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    const code = sent.errorResult?.result.type ?? "";
    throw new Error(`The network did not accept the transaction: ${sent.status} ${code}`.trim());
  }
  const result = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (result.status === "NOT_FOUND") throw new Error(`Transaction ${sent.hash} never landed`);
  if (result.status !== "SUCCESS") throw new TransactionFailed(sent.hash);
  return { hash: sent.hash, value: result.returnValue };
}

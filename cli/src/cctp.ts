// The server side of CCTP: chain clients, Circle's attestations and messages.

import { iris, isSource, publicClient, type SourceName, sources } from "@corridor/sdk/cctp";
import { StrKey } from "@stellar/stellar-sdk";

/** Public RPCs are rate limited. Set these to use your own. */
const rpcUrls: Record<SourceName, string | undefined> = {
  base: process.env.BASE_SEPOLIA_RPC_URL,
  ethereum: process.env.SEPOLIA_RPC_URL,
  arc: process.env.ARC_RPC_URL,
};
export const chainClient = (name: SourceName) => publicClient(sources[name], rpcUrls[name]);

export function sourceArg(): SourceName {
  const name = process.argv[2] ?? "base";
  if (!isSource(name)) {
    throw new Error(`unknown chain "${name}", use one of: ${Object.keys(sources).join(", ")}`);
  }
  return name;
}

// ---------- attestations ----------

export interface Attested {
  message: Buffer;
  attestation: Buffer;
}

const bytes = (value: string) => Buffer.from(value.replace(/^0x/, ""), "hex");

/** Attested messages of a burn transaction, or null while Circle waits. */
export async function attested(domain: number, burnTx: string): Promise<Attested[] | null> {
  const found = await iris<{
    messages: { message: string; attestation: string; status: string }[];
  }>(`/v2/messages/${domain}?transactionHash=${burnTx}`);
  if (!found?.messages.length || found.messages.some((m) => m.status !== "complete")) return null;
  return found.messages.map((m) => ({
    message: bytes(m.message),
    attestation: bytes(m.attestation),
  }));
}

/** Asks Circle to sign an expired message again. */
export const reattest = (message: Buffer) =>
  iris(`/v2/reattest/0x${nonceOf(message).toString("hex")}`, "POST");

// ---------- message fields ----------

const BODY = 148;
export const MINT_RECIPIENT = BODY + 36;
const EXPIRATION = BODY + 196;
const HOOK_DATA = BODY + 228;

export const nonceOf = (message: Buffer) => message.subarray(12, 44);

export const isAddressedTo = (message: Buffer, contractId: string) =>
  message.subarray(MINT_RECIPIENT, MINT_RECIPIENT + 32).equals(StrKey.decodeContract(contractId));

/** The request a burn pays, from its hook data (after the "CRD1" tag). */
export const requestOf = (message: Buffer) =>
  message.subarray(HOOK_DATA + 4, HOOK_DATA + 36).toString("hex");

/** Fast transfers must land before this Stellar ledger. 0 means no limit. */
export const expirationLedger = (message: Buffer) =>
  Number(BigInt(`0x${message.subarray(EXPIRATION, EXPIRATION + 32).toString("hex")}`));

// Circle CCTP V2: burning USDC on another chain to pay a Corridor request.
import { Address, StrKey } from "@stellar/stellar-sdk";
import {
  type Chain,
  type Hex,
  type PrivateKeyAccount,
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
} from "viem";
import { arcTestnet, baseSepolia, sepolia } from "viem/chains";

export const STELLAR_DOMAIN = 27;
const IRIS = "https://iris-api-sandbox.circle.com";

/** Circle deploys CCTP V2 at the same address on every EVM testnet. */
export const tokenMessenger = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";

export interface Source {
  chain: Chain;
  domain: number;
  usdc: Hex;
  rpc?: string;
}

/** Chains a payer can pay from. */
export const sources = {
  base: {
    chain: baseSepolia,
    domain: 6,
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    rpc: process.env.BASE_SEPOLIA_RPC_URL,
  },
  ethereum: {
    chain: sepolia,
    domain: 0,
    usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    rpc: process.env.SEPOLIA_RPC_URL,
  },
  arc: {
    chain: arcTestnet,
    domain: 26,
    usdc: "0x3600000000000000000000000000000000000000",
    rpc: process.env.ARC_RPC_URL,
  },
} satisfies Record<string, Source>;
export type SourceName = keyof typeof sources;

export function sourceArg(): SourceName {
  const name = process.argv[2] ?? "base";
  if (!(name in sources)) {
    throw new Error(`unknown chain "${name}", use one of: ${Object.keys(sources).join(", ")}`);
  }
  return name as SourceName;
}

export const tokenMessengerAbi = parseAbi([
  "function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
  "event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)",
]);

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
]);

export const publicClient = (source: Source) =>
  createPublicClient({ chain: source.chain, transport: http(source.rpc) });

// ---------- encoding ----------

const toHex = (bytes: Uint8Array): Hex => `0x${Buffer.from(bytes).toString("hex")}`;
export const fromHex = (value: string) => Buffer.from(value.replace(/^0x/, ""), "hex");

export const contractBytes32 = (id: string) => toHex(StrKey.decodeContract(id));

export const HOOK_TAG = "CRD1";

/** `"CRD1" | request ID (32) | refund address kind (1) | refund key (32)` */
export function hookData(requestId: Uint8Array, refundTo: string): Hex {
  if (requestId.length !== 32) throw new Error("a request ID is 32 bytes");
  const isContract = StrKey.isValidContract(refundTo);
  if (!isContract && !StrKey.isValidEd25519PublicKey(refundTo)) {
    throw new Error("the refund address must be a Stellar account or contract");
  }
  const key = Address.fromString(refundTo).toBuffer();
  return toHex(
    Buffer.concat([Buffer.from(HOOK_TAG), requestId, Buffer.from([isContract ? 1 : 0]), key]),
  );
}

/**
 * What to burn, in 6 decimals, so that at least `required` (7 decimals) is
 * minted on Stellar after Circle's fee, given in hundredths of a basis point.
 */
export function burnAmount(required: bigint, feeRate: bigint) {
  const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b;
  const net = ceil(required, 10n);
  let amount = ceil(net * 1_000_000n, 1_000_000n - feeRate);
  let maxFee = ceil(amount * feeRate, 1_000_000n);
  while (amount - maxFee < net) {
    amount += 1n;
    maxFee = ceil(amount * feeRate, 1_000_000n);
  }
  return { amount, maxFee };
}

// ---------- Circle's API ----------

async function iris<T>(path: string, method = "GET"): Promise<T | null> {
  const response = await fetch(IRIS + path, { method, signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Circle API ${response.status} for ${path}`);
  return (await response.json()) as T;
}

export interface Fee {
  finalityThreshold: number;
  /** Basis points, possibly fractional. */
  minimumFee: number;
  forwardFee?: { high: number };
}

export async function fees(from: number, to: number, forward = false): Promise<Fee[]> {
  const found = await iris<Fee[]>(`/v2/burn/USDC/fees/${from}/${to}${forward ? "?forward=true" : ""}`);
  if (!found?.length) throw new Error(`Circle has no route from domain ${from} to ${to}`);
  return found;
}

export interface Attested {
  message: Buffer;
  attestation: Buffer;
}

/** Attested messages of a burn transaction, or null while Circle waits. */
export async function attested(domain: number, burnTx: string): Promise<Attested[] | null> {
  const found = await iris<{
    messages: { message: string; attestation: string; status: string }[];
  }>(`/v2/messages/${domain}?transactionHash=${burnTx}`);
  if (!found?.messages.length || found.messages.some((m) => m.status !== "complete")) return null;
  return found.messages.map((m) => ({
    message: fromHex(m.message),
    attestation: fromHex(m.attestation),
  }));
}

/** Asks Circle to sign an expired message again. */
export const reattest = (message: Buffer) =>
  iris(`/v2/reattest/0x${nonceOf(message).toString("hex")}`, "POST");

// ---------- message fields ----------

const BODY = 148;
export const MINT_RECIPIENT = BODY + 36;
const EXPIRATION = BODY + 196;

export const nonceOf = (message: Buffer) => message.subarray(12, 44);

export const isAddressedTo = (message: Buffer, contractId: string) =>
  message.subarray(MINT_RECIPIENT, MINT_RECIPIENT + 32).equals(StrKey.decodeContract(contractId));

/** Fast transfers must land before this Stellar ledger. 0 means no limit. */
export const expirationLedger = (message: Buffer) =>
  Number(BigInt(`0x${message.subarray(EXPIRATION, EXPIRATION + 32).toString("hex")}`));

// ---------- paying ----------

/** Burns USDC on `source` so that it pays `requestId` on Stellar. */
export async function burnForRequest(
  source: Source,
  account: PrivateKeyAccount,
  payment: { router: string; requestId: Uint8Array; required: bigint; refundTo: string },
): Promise<Hex> {
  const client = publicClient(source);
  const wallet = createWalletClient({ account, chain: source.chain, transport: http(source.rpc) });

  const [fast] = (await fees(source.domain, STELLAR_DOMAIN)).sort(
    (a, b) => a.finalityThreshold - b.finalityThreshold,
  );
  const { amount, maxFee } = burnAmount(
    payment.required,
    BigInt(Math.ceil(fast.minimumFee * 100)),
  );

  const approval = await wallet.writeContract({
    address: source.usdc,
    abi: erc20Abi,
    functionName: "approve",
    args: [tokenMessenger, amount],
  });
  await client.waitForTransactionReceipt({ hash: approval, confirmations: 2 });

  // The router is the only address allowed to redeem the message, so the USDC
  // cannot be minted without the request being settled or the payer refunded.
  const router = contractBytes32(payment.router);
  const { request } = await client.simulateContract({
    account,
    address: tokenMessenger,
    abi: tokenMessengerAbi,
    functionName: "depositForBurnWithHook",
    args: [
      amount,
      STELLAR_DOMAIN,
      router,
      source.usdc,
      router,
      maxFee,
      fast.finalityThreshold,
      hookData(payment.requestId, payment.refundTo),
    ],
  });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`burn ${hash} failed`);
  return hash;
}

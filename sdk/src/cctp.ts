// Circle CCTP V2: burning USDC on another chain to pay a Corridor request.
import { Address, StrKey } from "@stellar/stellar-sdk";
import {
  type Chain,
  createPublicClient,
  type Hex,
  http,
  type PublicClient,
  parseAbi,
  type WalletClient,
} from "viem";
import { arcTestnet, baseSepolia, sepolia } from "viem/chains";
import { quoteBurn, routes, type SourceName, STELLAR_DOMAIN } from "./burn.ts";
import { concat, toHex, utf8 } from "./bytes.ts";

export * from "./burn.ts";

/** Circle deploys CCTP V2 at the same address on every EVM testnet. */
export const tokenMessenger = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";

export interface Source {
  chain: Chain;
  domain: number;
  usdc: Hex;
}

/** Chains a payer can pay from. */
export const sources = {
  base: { chain: baseSepolia, ...routes.base },
  ethereum: { chain: sepolia, ...routes.ethereum },
  arc: { chain: arcTestnet, ...routes.arc },
} satisfies Record<SourceName, Source>;

export const tokenMessengerAbi = parseAbi([
  "function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
  "event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)",
]);

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
]);

export const publicClient = (source: Source, rpcUrl?: string): PublicClient =>
  createPublicClient({ chain: source.chain, transport: http(rpcUrl) });

// ---------- encoding ----------

export const contractBytes32 = (id: string): Hex => `0x${toHex(StrKey.decodeContract(id))}`;

export const HOOK_TAG = "CRD1";

/** `"CRD1" | request ID (32) | refund address kind (1) | refund key (32)` */
export function hookData(requestId: Uint8Array, refundTo: string): Hex {
  if (requestId.length !== 32) throw new Error("a request ID is 32 bytes");
  const isContract = StrKey.isValidContract(refundTo);
  if (!isContract && !StrKey.isValidEd25519PublicKey(refundTo)) {
    throw new Error("the refund address must be a Stellar account or contract");
  }
  const key = new Uint8Array(Address.fromString(refundTo).toBuffer());
  return `0x${toHex(concat(utf8(HOOK_TAG), requestId, Uint8Array.of(isContract ? 1 : 0), key))}`;
}

// ---------- paying ----------

export interface BurnPayment {
  router: string;
  requestId: Uint8Array;
  required: bigint;
  /** The Stellar address that gets the money back if the request cannot be paid. */
  refundTo: string;
}

/** Burns USDC on `source` so that it pays a request on Stellar. */
export async function burnForRequest(
  source: Source,
  wallet: WalletClient,
  payment: BurnPayment,
  client = publicClient(source),
): Promise<Hex> {
  const account = wallet.account;
  if (!account) throw new Error("the wallet has no account");
  const { amount, maxFee, finality } = await quoteBurn(source, payment.required);
  const held = await client.readContract({
    address: source.usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  });
  if (held < amount) {
    const need = `${Number(amount) / 1e6} USDC on ${source.chain.name}`;
    throw new Error(`This wallet holds ${Number(held) / 1e6} USDC. The payment needs ${need}.`);
  }

  const approval = await wallet.writeContract({
    account,
    chain: source.chain,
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
      finality,
      hookData(payment.requestId, payment.refundTo),
    ],
  });
  const hash = await wallet.writeContract({ ...request, chain: source.chain });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`burn ${hash} failed`);
  return hash;
}

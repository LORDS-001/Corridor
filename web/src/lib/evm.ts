// Paying from an EVM wallet in the browser. Loaded only when a payer picks
// another chain.
import { burnForRequest, type SourceName, sources } from "@corridor/sdk/cctp";
import { createWalletClient, custom, type EIP1193Provider, type Hex } from "viem";
import { corridor } from "./corridor.ts";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/** Connects the browser's EVM wallet, switches it to `chain`, and pays. */
export async function payFrom(
  chain: SourceName,
  payment: { requestId: Uint8Array; required: bigint; refundTo: string },
  onStep: (step: string) => void,
): Promise<Hex> {
  if (!window.ethereum) {
    throw new Error("No EVM wallet found. Install MetaMask, or pay from a Stellar wallet.");
  }
  const source = sources[chain];
  const transport = custom(window.ethereum);
  onStep("Waiting for your wallet");
  const [account] = await createWalletClient({ transport }).requestAddresses();
  const wallet = createWalletClient({ account, chain: source.chain, transport });
  if ((await wallet.getChainId()) !== source.chain.id) {
    await wallet
      .switchChain({ id: source.chain.id })
      // The wallet may not know the network yet.
      .catch(() => wallet.addChain({ chain: source.chain }));
  }
  onStep("Approve, then pay in your wallet");
  return burnForRequest(source, wallet, { router: corridor.router, ...payment });
}

import { Corridor, type Deployment } from "@corridor/sdk";
import record from "../../../deployments.json";

/** What the demo and the attack lab add. A copy that has only been deployed has none of it. */
interface Evidence {
  cctp?: { source: string; outcome: string; request: string; burn: string; relay: string }[];
  cashouts?: {
    outcome: string;
    request: string;
    payout?: string;
    anchor_transaction?: string;
    anchor_paid?: string;
  }[];
  attacks: { id: string; attack: string; error: string; code?: number; hash: string }[];
}

export const deployment: Deployment & Evidence = record;
export const corridor = new Corridor({
  deployment,
  rpcUrl: import.meta.env.VITE_STELLAR_RPC_URL,
  serviceUrl: import.meta.env.VITE_SERVICE_URL ?? "http://localhost:8787",
});

export const EXPLORER = "https://stellar.expert/explorer/testnet";

/** The code of a coin this deployment knows, by its contract. */
export const coinName = (contract: string) =>
  Object.entries(deployment.coins).find(([, coin]) => coin.contract === contract)?.[0] ??
  (contract === deployment.external.usdc ? "USDC" : "Unknown coin");

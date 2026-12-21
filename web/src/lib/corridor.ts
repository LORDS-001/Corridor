import { Corridor } from "@corridor/sdk";
import deployment from "../../../deployments.json";

export { deployment };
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

import { Corridor } from "@corridor/sdk";
import { deployment } from "./deployment.ts";

export { deployment };

// "/" means the address that the app itself came from.
export const serviceUrl = new URL(
  import.meta.env.VITE_SERVICE_URL ?? "http://localhost:8787",
  window.location.origin,
).href.replace(/\/$/, "");

export const corridor = new Corridor({
  deployment,
  rpcUrl: import.meta.env.VITE_STELLAR_RPC_URL,
  serviceUrl,
});

export const EXPLORER = "https://stellar.expert/explorer/testnet";

/** The code of a coin this deployment knows, by its contract. */
export const coinName = (contract: string) =>
  Object.entries(deployment.coins).find(([, coin]) => coin.contract === contract)?.[0] ??
  (contract === deployment.external.usdc ? "USDC" : "Unknown coin");

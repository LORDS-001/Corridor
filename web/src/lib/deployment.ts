// deployments.json, typed for the app and its browser tests.
import type { Deployment } from "@corridor/sdk";
import record from "../../../deployments.json" with { type: "json" };

/** What the demo and the attack lab add. A copy that has only been deployed has none of it. */
interface Evidence {
  cctp?: { source: string; outcome: string; request: string; burn: string; relay: string }[];
  cashouts?: {
    outcome: string;
    request: string;
    payout?: string;
    anchor_transaction?: string;
    anchor_paid?: string;
    floor_cents?: string;
    requoted?: string;
  }[];
  attacks: { id: string; attack: string; error: string; code?: number; hash: string }[];
}

export const deployment: Deployment & Evidence = record;

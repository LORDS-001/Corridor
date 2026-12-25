// An AI agent's side of x402: pays a Corridor request with one HTTP call, from
// a plain Stellar key. Run as a script, it creates a request, pays it this way
// through a running service and records both transactions in deployments.json.
//
//   node src/agent.ts [service URL]     default: http://localhost:8787
import { fileURLToPath } from "node:url";
import type { Keypair } from "@stellar/stellar-sdk";
import { decodePaymentResponseHeader, wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import {
  connect,
  createRequest,
  explorer,
  external,
  hex,
  loadDeployment,
  ONE,
  read,
  rpcUrl,
  updateDeployment,
} from "./stellar.ts";
import { wallets } from "./wallets.ts";

export const X402_NETWORK = "stellar:testnet";

export interface X402Paid {
  request: string;
  status: string;
  payer: string;
  /** The agent's USDC transfer, which x402 settled. */
  transfer: string;
  /** The router payment it became. */
  payment?: string;
  receipt: string;
}

/**
 * Pays request `id` through the service's x402 endpoint. `cap` is the most
 * the agent will pay, in US dollars: x402 clients refuse anything above it.
 */
export async function payWithX402(
  service: string,
  id: string,
  key: Keypair,
  cap = 10,
): Promise<X402Paid> {
  const pay = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [
      {
        network: X402_NETWORK,
        client: new ExactStellarScheme(createEd25519Signer(key.secret(), X402_NETWORK), {
          url: rpcUrl,
        }),
      },
    ],
    spendControls: { maxAmountPerPayment: `$${cap}` },
  });
  const response = await pay(`${service.replace(/\/$/, "")}/v1/requests/${id}/x402`, {
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await response.json().catch(() => ({}))) as Partial<X402Paid> & {
    error?: string;
  };
  if (!response.ok) throw new Error(body.error ?? `the service answered ${response.status}`);
  const header = response.headers.get("payment-response");
  if (header && !decodePaymentResponseHeader(header).success) {
    throw new Error("the service says the payment did not settle");
  }
  return body as X402Paid;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const service = process.argv[2] ?? "http://localhost:8787";
  const d = loadDeployment();
  const { admin, agent, x402Payee: payee } = await wallets("admin", "agent", "x402Payee");
  const [asPayee, usdc] = await Promise.all([
    connect(d.contracts.router.id, payee),
    connect(external.usdc, agent),
  ]);
  const balance = (id: string) => read<bigint>(usdc, "balance", { id });
  const asked = 2n * ONE;
  const request = await createRequest(asPayee, payee, admin.publicKey(), asked);
  const id = hex(request.value);
  console.log(`Request ${id}\n  ${explorer(request.hash)}`);

  const before = await Promise.all([agent, payee].map((k) => balance(k.publicKey())));
  const started = Date.now();
  const paid = await payWithX402(service, id, agent);
  const after = await Promise.all([agent, payee].map((k) => balance(k.publicKey())));
  const [spent, landed] = [before[0] - after[0], after[1] - before[1]];
  console.log(`Paid by x402 in ${Math.round((Date.now() - started) / 1_000)}s: agent -${spent}`);
  console.log(`  transfer ${explorer(paid.transfer)}`);
  console.log(`  payment  ${paid.payment ? explorer(paid.payment) : "(recorded on the ledger)"}`);
  if (paid.status !== "Paid" || spent !== asked || landed !== asked || !paid.payment) {
    throw new Error(`unexpected result: agent paid ${spent}, payee got ${landed}`);
  }
  const { x402 } = (await (await fetch(`${service}/v1/config`)).json()) as {
    x402: { payTo: string };
  };
  updateDeployment((latest) => {
    latest.x402 = {
      request: id,
      payer: agent.publicKey(),
      intake: x402.payTo,
      created: request.hash,
      transfer: paid.transfer,
      payment: paid.payment!,
    };
  });
  console.log("Recorded in deployments.json");
}

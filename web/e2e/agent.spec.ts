import { expect, test } from "@playwright/test";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { payWithX402 } from "../../cli/src/agent.ts";
import { connect, createRequest, ONE, read } from "../../cli/src/stellar.ts";
import { haveUsdc } from "../../cli/src/wallets.ts";
import { Corridor } from "../../sdk/src/index.ts";
import { deployment, live } from "./support.ts";

const server = new rpc.Server("https://soroban-testnet.stellar.org");
/** A new testnet account that holds USDC, bought with test XLM. */
async function withUsdc(amount: bigint) {
  const key = Keypair.random();
  await server.fundAddress(key.publicKey());
  await haveUsdc(key, amount);
  return key;
}

test("an agent pays a request with x402, live on testnet", async ({ baseURL }) => {
  test.skip(!live, "needs the real service, which holds the x402 keys");
  test.setTimeout(180_000);
  const service = baseURL!.replace(/\/$/, "");
  const [agent, payee] = await Promise.all([withUsdc(3n * ONE), withUsdc(ONE)]);
  const router = await connect(deployment.contracts.router.id, payee);
  const asked = 2n * ONE;
  const { value } = await createRequest(router, payee, payee.publicKey(), asked);
  const id = Buffer.from(value).toString("hex");
  const endpoint = `${service}/v1/requests/${id}/x402`;

  // Without a payment, the endpoint says exactly what to pay.
  const unpaid = await fetch(endpoint);
  expect(unpaid.status).toBe(402);
  const [wanted] = decodePaymentRequiredHeader(unpaid.headers.get("payment-required")!).accepts;
  expect(wanted).toMatchObject({
    scheme: "exact",
    network: "stellar:testnet",
    asset: deployment.external.usdc,
    amount: asked.toString(),
  });

  const usdc = await connect(deployment.external.usdc, payee);
  const balance = (id: string) => read<bigint>(usdc, "balance", { id });
  const before = await Promise.all([agent, payee].map((k) => balance(k.publicKey())));
  const paid = await payWithX402(service, id, agent, 3);
  expect(paid.status).toBe("Paid");
  const after = await Promise.all([agent, payee].map((k) => balance(k.publicKey())));
  expect([before[0] - after[0], after[1] - before[1]]).toEqual([asked, asked]);
  expect((await new Corridor({ deployment }).request(id))?.status).toBe("Paid");

  // Asking again shows the payment and takes nothing more.
  const again = await fetch(endpoint);
  expect(again.status).toBe(200);
  expect(await balance(agent.publicKey())).toBe(after[0]);
});

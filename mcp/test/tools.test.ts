import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaymentRequest, Quote } from "@corridor/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transaction } from "@stellar/stellar-sdk";
import { corridorServer, type ToolDeps } from "../src/tools.ts";

const ID = "ab".repeat(32);
const WALLET = "GAGENT";
const ACCOUNT = "CPAYOUT";

const quote: Quote = {
  id: "q1",
  hash: "00".repeat(32),
  anchor: { name: "testanchor.stellar.org", account: "GANCHOR", simulated: true },
  fiat: "USD",
  fiatAmount: 500,
  usdc: "51200000",
  fee: "0.12",
  rate: 0.9766,
  expiresAt: "2026-12-25T12:00:00Z",
  compared: [{ anchor: "testanchor.stellar.org", usdc: "51200000", fee: "0.12" }],
};

const open: PaymentRequest = {
  id: ID,
  payee: ACCOUNT,
  fiatCode: "USD",
  fiatAmount: 500n,
  fiatFloor: 495n,
  usdcRequired: 51_200_000n,
  anchor: "GANCHOR",
  quoteHash: quote.hash,
  quoteExpires: new Date("2026-12-25T12:00:00Z"),
  requestExpires: new Date("2026-12-26T12:00:00Z"),
  maxSlippageBps: 100,
  status: "Open",
};

async function connect(overrides: Partial<ToolDeps["corridor"]> = {}) {
  const steps: string[] = [];
  let hasAccount = false;
  const tx = (name: string) => ({ name }) as unknown as Transaction;
  const deps: ToolDeps = {
    corridor: {
      request: async (id) => (id === ID ? open : undefined),
      receipt: async () => undefined,
      progress: async () => ({}),
      quote: async (input) => {
        steps.push(`quote ${input.amount}`);
        return quote;
      },
      createRequest: async (_, input) => {
        steps.push(`create floor ${input.floor}`);
        return tx("create");
      },
      payoutAccount: () => ACCOUNT,
      hasPayoutAccount: async () => hasAccount,
      createPayoutAccount: async () => tx("account"),
      ...overrides,
    },
    wallet: async () => WALLET,
    submit: async (sent) => {
      const { name } = sent as unknown as { name: string };
      steps.push(`submit ${name}`);
      if (name === "account") hasAccount = true;
      return { hash: `${name}-tx`, value: name === "create" ? Buffer.from(ID, "hex") : undefined };
    },
    payWithX402: async (id, max) => {
      steps.push(`x402 ${id.slice(0, 4)} ${max}`);
      return { status: "Paid" };
    },
    site: "https://app.test",
    service: "https://api.test",
  };
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([corridorServer(deps).connect(serverSide), client.connect(clientSide)]);
  return { client, steps };
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as { text: string }[])[0].text;

test("the server offers the five tools, read-only ones marked", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "create_request",
    "get_quote",
    "get_receipt",
    "get_status",
    "pay_request",
  ]);
  const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
  assert.deepEqual(readOnly.sort(), ["get_quote", "get_receipt", "get_status"]);
});

test("create_request sets up the payout account once, then creates the request", async () => {
  const { client, steps } = await connect();
  const result = await client.callTool({
    name: "create_request",
    arguments: { amount_cents: 500 },
  });
  assert.ok(!result.isError, text(result));
  const answer = JSON.parse(text(result));
  assert.equal(answer.id, ID);
  assert.equal(answer.links.pay, `https://app.test/pay/${ID}`);
  assert.equal(answer.links.x402, `https://api.test/v1/requests/${ID}/x402`);
  assert.equal(answer.payer_sends, "5.12 USDC");
  assert.deepEqual(steps, ["submit account", "quote 500", "create floor 495", "submit create"]);

  await client.callTool({ name: "create_request", arguments: { amount_cents: 500 } });
  assert.equal(steps.filter((s) => s === "submit account").length, 1);
});

test("a floor above the amount is refused before anything is signed", async () => {
  const { client, steps } = await connect();
  const result = await client.callTool({
    name: "create_request",
    arguments: { amount_cents: 500, floor_cents: 600 },
  });
  assert.ok(result.isError);
  assert.match(text(result), /floor/);
  assert.deepEqual(steps, []);
});

test("status and receipt read the ledger, and say when there is nothing to read", async () => {
  const { client } = await connect();
  const status = JSON.parse(
    text(await client.callTool({ name: "get_status", arguments: { id: ID } })),
  );
  assert.deepEqual([status.status, status.asks, status.floor], ["Open", "5.00 USD", "4.95 USD"]);

  const receipt = await client.callTool({ name: "get_receipt", arguments: { id: ID } });
  assert.ok(receipt.isError);
  assert.match(text(receipt), /not paid yet/);

  const unknown = await client.callTool({ name: "get_status", arguments: { id: "cd".repeat(32) } });
  assert.ok(unknown.isError);
  assert.match(text(unknown), /no request/);
});

test("arguments are checked against the schema", async () => {
  const { client, steps } = await connect();
  const bad = await client.callTool({ name: "pay_request", arguments: { id: "xyz", max_usd: 5 } });
  assert.ok(bad.isError);
  const tooMuch = await client.callTool({
    name: "pay_request",
    arguments: { id: ID, max_usd: 500 },
  });
  assert.ok(tooMuch.isError);
  assert.deepEqual(steps, []);
});

test("pay_request pays through x402 with the agent's cap", async () => {
  const { client, steps } = await connect();
  const paid = await client.callTool({ name: "pay_request", arguments: { id: ID, max_usd: 6 } });
  assert.ok(!paid.isError, text(paid));
  assert.deepEqual(steps, ["x402 abab 6"]);
});

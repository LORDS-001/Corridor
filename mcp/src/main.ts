#!/usr/bin/env node
// Corridor as an MCP server, over stdio. Testnet only.
//
// The agent's wallet is CORRIDOR_SECRET_KEY (a testnet S... key) if set, or
// else a throwaway key in .corridor/keys.json, funded with test XLM the first
// time. Before it pays, it buys the test USDC it lacks with test XLM.
// CORRIDOR_SERVICE_URL picks the service; by default the public one.
//
//   claude mcp add corridor -- node /path/to/Corridor/mcp/src/main.ts
import { payWithX402 } from "@corridor/cli/agent.ts";
import { accounts, loadDeployment, rpcUrl, submit } from "@corridor/cli/stellar.ts";
import { haveUsdc } from "@corridor/cli/wallets.ts";
import { Corridor } from "@corridor/sdk";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { corridorServer } from "./tools.ts";

const PUBLIC = "https://corridor-production-c111f86c.up.railway.app";
const service = (process.env.CORRIDOR_SERVICE_URL ?? PUBLIC).replace(/\/$/, "");
const site = (process.env.CORRIDOR_SITE_URL ?? service).replace(/\/$/, "");
const corridor = new Corridor({ deployment: loadDeployment(), rpcUrl, serviceUrl: service });

let key: Promise<Keypair> | undefined;
const agentKey = () => {
  const secret = process.env.CORRIDOR_SECRET_KEY;
  key ??= secret
    ? Promise.resolve(Keypair.fromSecret(secret))
    : accounts("mcpAgent").then(({ mcpAgent }) => mcpAgent);
  return key;
};

const server = corridorServer({
  corridor,
  site,
  service,
  wallet: async () => (await agentKey()).publicKey(),
  submit: async (tx) => {
    const { hash, result } = await submit(tx, await agentKey());
    if (result.status !== "SUCCESS") throw new Error(`Transaction ${hash} failed`);
    return { hash, value: result.returnValue && scValToNative(result.returnValue) };
  },
  payWithX402: async (id, maxUsd) => {
    const request = await corridor.request(id);
    if (!request) throw new Error(`There is no request ${id} on the ledger`);
    const usdc = Number(request.usdcRequired) / 1e7;
    if (usdc > maxUsd) throw new Error(`The request asks ${usdc} USDC, more than ${maxUsd}`);
    const key = await agentKey();
    await haveUsdc(key, request.usdcRequired);
    return payWithX402(service, id, key, maxUsd);
  },
});

// stdout carries the protocol, so the scripts' progress lines go to stderr.
console.log = console.error;
await server.connect(new StdioServerTransport());

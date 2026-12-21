// Sends testnet USDC from Stellar to the demo payer's wallet on another chain,
// so the cross-chain demo needs no USDC faucet. Circle's Forwarding Service
// mints on the other side. On Arc, USDC also pays for gas.
//
//   node src/fund.ts [base|ethereum|arc] [USDC]
import { setTimeout as sleep } from "node:timers/promises";
import { erc20Abi, fees, STELLAR_DOMAIN, sources } from "@corridor/sdk/cctp";
import { chainClient, sourceArg } from "./cctp.ts";
import { accounts, call, connect, evmAccount, explorer, external, ONE, server } from "./stellar.ts";

const name = sourceArg();
const source = sources[name];
const amount = BigInt(process.argv[3] ?? 5) * ONE;

const { admin } = await accounts("admin");
const wallet = evmAccount();
const client = chainClient(name);
const balance = () =>
  client.readContract({
    address: source.usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [wallet.address],
  });

const before = await balance();
const [quote] = await fees(STELLAR_DOMAIN, source.domain, true);
const [usdc, minter] = await Promise.all(
  [external.usdc, external.cctpMinter].map((id) => connect(id, admin)),
);
await call(usdc, "approve", {
  from: admin.publicKey(),
  spender: external.cctpMinter,
  amount,
  expiration_ledger: (await server.getLatestLedger()).sequence + 100,
});
const burn = await call(minter, "deposit_for_burn_with_hook", {
  caller: admin.publicKey(),
  amount,
  destination_domain: source.domain,
  mint_recipient: Buffer.concat([Buffer.alloc(12), Buffer.from(wallet.address.slice(2), "hex")]),
  burn_token: external.usdc,
  destination_caller: Buffer.alloc(32),
  max_fee: BigInt(quote.forwardFee!.high) * 10n, // Circle quotes 6 decimals, Stellar uses 7
  min_finality_threshold: quote.finalityThreshold,
  hook_data: Buffer.concat([Buffer.from("cctp-forward"), Buffer.alloc(20)]),
});
console.log(`Burned on Stellar: ${explorer(burn.hash)}`);

while ((await balance()) === before) await sleep(3_000);
console.log(
  `${wallet.address} now has ${Number(await balance()) / 1e6} USDC on ${source.chain.name}`,
);

// Sends testnet USDC from Stellar to the demo payer's wallet on another chain,
// so the cross-chain demo needs no USDC faucet. Circle's Forwarding Service
// mints on the other side. On Arc, USDC also pays for gas.
//
//   node src/fund.ts [arc|base|ethereum] [USDC]
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { erc20Abi, fees, type SourceName, STELLAR_DOMAIN, sources } from "@corridor/sdk/cctp";
import { chainClient, sourceArg } from "./cctp.ts";
import { accounts, call, connect, evmAccount, explorer, external, ONE, server } from "./stellar.ts";

function usdcOn(name: SourceName): Promise<bigint> {
  return chainClient(name).readContract({
    address: sources[name].usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [evmAccount().address],
  });
}

/** Sends `amount` whole USDC and waits until it arrives. */
async function fund(name: SourceName, amount: bigint) {
  const source = sources[name];
  const wallet = evmAccount();
  const { admin } = await accounts("admin");
  const before = await usdcOn(name);
  const [quote] = await fees(STELLAR_DOMAIN, source.domain, true);
  const [usdc, minter] = await Promise.all(
    [external.usdc, external.cctpMinter].map((id) => connect(id, admin)),
  );
  await call(usdc, "approve", {
    from: admin.publicKey(),
    spender: external.cctpMinter,
    amount: amount * ONE,
    expiration_ledger: (await server.getLatestLedger()).sequence + 100,
  });
  const burn = await call(minter, "deposit_for_burn_with_hook", {
    caller: admin.publicKey(),
    amount: amount * ONE,
    destination_domain: source.domain,
    mint_recipient: Buffer.concat([Buffer.alloc(12), Buffer.from(wallet.address.slice(2), "hex")]),
    burn_token: external.usdc,
    destination_caller: Buffer.alloc(32),
    max_fee: BigInt(quote.forwardFee!.high) * 10n, // Circle quotes 6 decimals, Stellar uses 7
    min_finality_threshold: quote.finalityThreshold,
    hook_data: Buffer.concat([Buffer.from("cctp-forward"), Buffer.alloc(20)]),
  });
  console.log(`Burned on Stellar: ${explorer(burn.hash)}`);

  while ((await usdcOn(name)) === before) await sleep(3_000);
  console.log(
    `${wallet.address} now has ${Number(await usdcOn(name)) / 1e6} USDC on ${source.chain.name}`,
  );
}

/** Makes sure the demo wallet can pay a couple of small requests from `name`. */
export async function ensureFunds(name: SourceName) {
  if ((await usdcOn(name)) < 3_000_000n) {
    console.log(`Sending 5 USDC to the demo wallet on ${sources[name].chain.name}`);
    await fund(name, 5n);
  }
  const { address } = evmAccount();
  if ((await chainClient(name).getBalance({ address })) === 0n) {
    throw new Error(`${address} needs testnet ETH for gas. On Arc, USDC pays for gas instead.`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await fund(sourceArg(), BigInt(process.argv[3] ?? 5));
}

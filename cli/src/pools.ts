// Keeps the test coins' Soroswap pools near their oracle price.
import type { Keypair } from "@stellar/stellar-sdk";
import { ONE, call, connect, external, loadDeployment, read } from "./stellar.ts";

/** Swaps straight on Soroswap. Returns the proceeds. */
export async function swap(trader: Keypair, from: string, to: string, amount: bigint) {
  const soroswap = await connect(external.soroswapRouter, trader);
  const { value } = await call<{ unwrap(): bigint[] }>(soroswap, "swap_exact_tokens_for_tokens", {
    amount_in: amount,
    amount_out_min: 0n,
    path: [from, to],
    to: trader.publicKey(),
    deadline: BigInt(Math.floor(Date.now() / 1_000) + 600),
  });
  return value.unwrap()[1];
}

/**
 * Plays the arbitrageur. Every coin payment sells the coin into its test pool,
 * and nobody else trades these test pools, so after a few runs the pool's rate
 * drifts past the guard's limit. Buys the coin with USDC until selling
 * `amount` returns within 0.6% of the oracle value, fee included.
 */
export async function alignPool(trader: Keypair, coin: string, amount: bigint) {
  const d = loadDeployment();
  const [guard, soroswap] = await Promise.all([
    connect(d.contracts.priceGuard.id, trader),
    connect(external.soroswapRouter, trader),
  ]);
  const price = await read<bigint>(guard, "price", { asset: coin }); // USD, 8 decimals
  const fair = (amount * price) / 100_000_000n;
  for (let round = 0; round < 30; round++) {
    const out = await read<{ unwrap(): bigint[] }>(soroswap, "router_get_amounts_out", {
      amount_in: amount,
      path: [coin, external.usdc],
    });
    if (out.unwrap()[1] * 1_000n >= fair * 994n) return;
    await swap(trader, external.usdc, coin, ONE);
  }
  throw new Error(`the ${coin} pool is still off the oracle rate`);
}

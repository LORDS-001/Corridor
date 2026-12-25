// Funded throwaway accounts for the live scripts.
import { Asset, type Keypair, Operation, type xdr } from "@stellar/stellar-sdk";
import {
  accounts,
  connect,
  external,
  loadDeployment,
  ONE,
  passphrase,
  read,
  send,
} from "./stellar.ts";

type Coin = "USDC" | "tPYUSD";
interface Role {
  trusts?: Coin[];
  /** Topped up from the payer (USDC) or the issuer (test coins). */
  needs?: Partial<Record<Coin, bigint>>;
}

/**
 * An account can only have one transaction in flight, so scripts and attack
 * lanes that run side by side each get their own.
 */
const ROLES = {
  // Set up by deploy.ts, and holding whatever the others are topped up from.
  admin: {},
  payee: {},
  payer: {},
  cashout: {},
  relayer: {},
  /** Pays network fees for passkey accounts. */
  sponsor: {},

  payPayee: { trusts: ["USDC"] },
  payoutPayer: { needs: { USDC: 30n } },
  basePayee: { trusts: ["USDC"] },
  basePayer: { trusts: ["USDC"] },
  baseRelayer: {},
  ethereumPayee: { trusts: ["USDC"] },
  ethereumPayer: { trusts: ["USDC"] },
  ethereumRelayer: {},
  arcPayee: { trusts: ["USDC"] },
  arcPayer: { trusts: ["USDC"] },
  arcRelayer: {},

  /** Pays with x402, as an AI agent would. */
  agent: { needs: { USDC: 5n } },
  x402Payee: { trusts: ["USDC"] },

  labPayeeA: { trusts: ["USDC"] },
  labPayeeB: { trusts: ["USDC"] },
  labPayeeC: { trusts: ["USDC"] },
  labPayer: { needs: { USDC: 10n } },
  labRival: { needs: { USDC: 10n } },
  labBuyer: { needs: { USDC: 20n } },
  labCoinPayer: { trusts: ["USDC"], needs: { tPYUSD: 11n } },
  labTrader: { needs: { USDC: 40n, tPYUSD: 310n } },
} satisfies Record<string, Role>;
export type RoleName = keyof typeof ROLES;

export const ALL = Object.keys(ROLES) as RoleName[];
export const LAB = [
  "labPayeeA",
  "labPayeeB",
  "labPayeeC",
  "labPayer",
  "labRival",
  "labBuyer",
  "labCoinPayer",
  "labTrader",
] as const satisfies RoleName[];

/** Creates the accounts, adds their trustlines and tops them up. */
export async function wallets<N extends RoleName>(...names: N[]): Promise<Record<N, Keypair>> {
  const keys = await accounts<RoleName>("admin", "payer", ...names);
  const { admin, payer } = keys;
  const issuer = loadDeployment().coins.tPYUSD.asset.split(":")[1];
  const assets: Record<Coin, Asset> = {
    USDC: new Asset("USDC", external.usdcIssuer),
    tPYUSD: new Asset("tPYUSD", issuer),
  };
  const tokens = Object.fromEntries(
    await Promise.all(
      Object.entries(assets).map(async ([coin, asset]) => [
        coin,
        await connect(asset.contractId(passphrase), admin),
      ]),
    ),
  );

  const topUps = new Map<Keypair, xdr.Operation[]>([
    [payer, []],
    [admin, []],
  ]);
  await Promise.all(
    names.map(async (name) => {
      const { trusts = [], needs = {} } = ROLES[name] as Role;
      const id = keys[name].publicKey();
      const missing: Coin[] = [];
      for (const coin of new Set([...trusts, ...(Object.keys(needs) as Coin[])])) {
        // Without a trustline, asking for the balance is an error.
        const held = await read<bigint>(tokens[coin], "balance", { id }).catch(() => undefined);
        if (held === undefined) missing.push(coin);
        const need = needs[coin] ?? 0n;
        if ((held ?? 0n) >= need * ONE) continue;
        topUps.get(coin === "USDC" ? payer : admin)!.push(
          Operation.payment({
            destination: id,
            asset: assets[coin],
            amount: (need * 2n).toString(), // enough for the next run too
          }),
        );
      }
      if (missing.length) {
        const trust = missing.map((coin) => Operation.changeTrust({ asset: assets[coin] }));
        await send(keys[name], ...trust);
      }
    }),
  );
  await Promise.all([...topUps].map(([from, ops]) => ops.length && send(from, ...ops)));
  return Object.fromEntries(names.map((n) => [n, keys[n]])) as Record<N, Keypair>;
}

/**
 * Makes sure `key` holds at least `amount` USDC (7 decimals), buying what is
 * missing with test XLM on the testnet exchange. Needs no other account.
 */
export async function haveUsdc(key: Keypair, amount: bigint) {
  const usdc = await connect(external.usdc, key);
  const held = await read<bigint>(usdc, "balance", { id: key.publicKey() }).catch(() => undefined);
  if ((held ?? 0n) >= amount) return;
  const asset = new Asset("USDC", external.usdcIssuer);
  const missing = amount - (held ?? 0n);
  await send(
    key,
    ...(held === undefined ? [Operation.changeTrust({ asset })] : []),
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: "3000",
      destination: key.publicKey(),
      destAsset: asset,
      // Whole USDC, rounded up, plus one for the next payment.
      destAmount: (missing / ONE + 2n).toString(),
    }),
  );
}

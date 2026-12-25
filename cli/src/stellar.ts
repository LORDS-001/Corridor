// Shared testnet plumbing: accounts, contract calls and deployments.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type AccountSigner, buildAsAccount } from "@corridor/sdk/account";
import {
  contract,
  Keypair,
  Networks,
  rpc,
  StrKey,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { writeJson } from "./json-file.ts";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export const passphrase = Networks.TESTNET;
export const rpcUrl = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const server = new rpc.Server(rpcUrl);
export const network = { server, passphrase };

/** Contracts on testnet that Corridor uses but did not deploy. */
export const external = {
  usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  soroswapRouter: "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD",
  cctpTransmitter: "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
  cctpMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
  reflector: "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63",
  redstone: "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3",
  /** SDF's test anchor (testanchor.stellar.org): its SEP-45 web auth contract. */
  testAnchorWebAuth: "CD3LA6RKF5D2FN2R2L57MWXLBRSEWWENE74YBEFZSSGNJRJGICFGQXMX",
  /** Where the test anchor asks USDC withdrawals to be sent. */
  testAnchorAccount: "GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF",
};

/** One whole token in Stellar's 7 decimals. */
export const ONE = 10_000_000n;

// ---------- accounts ----------

const keysFile = `${root}.corridor/keys.json`;

const loadKeys = (): Record<string, string> =>
  existsSync(keysFile) ? JSON.parse(readFileSync(keysFile, "utf8")) : {};

const saveKeys = (keys: Record<string, string>) => writeJson(keysFile, keys, 0o600);

/** The demo payer's throwaway wallet on EVM testnets. */
export function evmAccount() {
  const keys = loadKeys();
  if (!keys.evm) {
    keys.evm = generatePrivateKey();
    saveKeys(keys);
  }
  return privateKeyToAccount(keys.evm as `0x${string}`);
}

/** Throwaway testnet accounts, created and funded on first use. */
export async function accounts<N extends string>(...names: N[]): Promise<Record<N, Keypair>> {
  const saved = loadKeys();
  const missing = names.filter((n) => !saved[n]);
  await Promise.all(
    missing.map(async (name) => {
      const key = Keypair.random();
      await server.fundAddress(key.publicKey());
      saved[name] = key.secret();
    }),
  );
  if (missing.length) saveKeys(saved);
  return Object.fromEntries(names.map((n) => [n, Keypair.fromSecret(saved[n])])) as Record<
    N,
    Keypair
  >;
}

// ---------- transactions ----------

/** Signs, submits and waits. Resolves for failed transactions too. */
export async function submit(tx: Transaction, signer: Keypair) {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") {
    const code = sent.errorResult?.result.type ?? "";
    throw new Error(`transaction ${sent.hash} was not accepted: ${sent.status} ${code}`.trim());
  }
  const result = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (result.status === "NOT_FOUND") throw new Error(`transaction ${sent.hash} never landed`);
  return { hash: sent.hash, result };
}

/** Submits operations from `signer` in one transaction and requires success. */
export async function send(signer: Keypair, ...operations: xdr.Operation[]) {
  const source = await server.getAccount(signer.publicKey());
  const builder = new TransactionBuilder(source, {
    fee: "100000",
    networkPassphrase: passphrase,
  }).setTimeout(300);
  for (const op of operations) builder.addOperation(op);
  let tx = builder.build();
  if (operations[0].body.type === "invokeHostFunction") tx = await server.prepareTransaction(tx);
  const { hash, result } = await submit(tx, signer);
  if (result.status !== "SUCCESS") throw new Error(`transaction ${hash} failed`);
  return { hash, result };
}

// ---------- contracts ----------

export type Client = contract.Client;

export function signing(signer: Keypair) {
  return {
    publicKey: signer.publicKey(),
    networkPassphrase: passphrase,
    rpcUrl,
    ...contract.basicNodeSigner(signer, passphrase),
  };
}

export function connect(contractId: string, signer: Keypair): Promise<Client> {
  return contract.Client.from({ contractId, ...signing(signer) });
}

type Args = Record<string, unknown>;

const TRANSIENT = /Account not found|fetch failed|ECONNRESET|ETIMEDOUT|status code (429|5\d\d)/;

/**
 * Builds and simulates a call. The public RPC now and then loses sight of an
 * account that exists, so this retries. Safe, because nothing is sent yet.
 */
async function simulate<T>(client: Client, method: string, args: Args) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await contract.Client.invoke<T>(client, method, args);
    } catch (error) {
      if (attempt === 4 || !TRANSIENT.test(String(error))) throw error;
      await sleep(attempt * 1_000);
    }
  }
}

export async function read<T>(client: Client, method: string, args: Args): Promise<T> {
  return (await simulate<T>(client, method, args)).result;
}

export const contractExists = (id: string) =>
  server.getContractInstance(id).then(
    () => true,
    () => false,
  );

/** Calls a contract function in a transaction and requires success. */
export async function call<T = unknown>(client: Client, method: string, args: Args) {
  const tx = await simulate<T>(client, method, args);
  const sent = await tx.signAndSend({ force: true });
  const hash = sent.sendTransactionResponse!.hash;
  if (sent.getTransactionResponse?.status !== "SUCCESS") {
    throw new Error(`${method} failed in transaction ${hash}`);
  }
  return { hash, value: sent.result };
}

/** The last contract error a contract raised, as recorded on the ledger. */
export function contractError(
  result: rpc.Api.GetFailedTransactionResponse,
  contractId: string,
): number | undefined {
  const raised = (result.diagnosticEventsXdr ?? [])
    .map(({ event }) => event)
    .filter((e) => e.contractId && StrKey.encodeContract(e.contractId.toBytes()) === contractId)
    .map((e) => e.body.v0.topics.map((topic) => scValToNative(topic)))
    .filter(([kind, error]) => kind === "error" && error.type === "contract");
  return raised.at(-1)?.[1].code;
}

/** The contract error a call would fail with now, or undefined if it would work. */
export async function simulationError(
  client: Client,
  method: string,
  args: Args,
): Promise<string | undefined> {
  const tx = await simulate(client, method, args);
  const simulation = tx.simulation!;
  if (!rpc.Api.isSimulationError(simulation)) return undefined;
  const code = /^HostError: Error\(Contract, #(\d+)\)/.exec(simulation.error)?.[1];
  const known = client.spec.errorCases().find((e) => e.value === Number(code));
  return known?.name.toString() ?? simulation.error.split("\n")[0];
}

/** A call that simulates successfully now, kept unsigned to submit later. */
export async function prepare(client: Client, method: string, args: Args): Promise<Transaction> {
  const tx = await simulate(client, method, args);
  void tx.simulationData; // throws if the simulation failed
  return tx.built!;
}

/**
 * Calls a contract as a smart account and requires success. Takes ScVals when
 * the contract's published spec is too narrow for the arguments.
 */
export async function callAsAccount<T = unknown>(
  client: Client,
  method: string,
  args: Args | xdr.ScVal[],
  signer: AccountSigner,
  feePayer: Keypair,
): Promise<{ hash: string; value: T }> {
  const values = Array.isArray(args) ? args : client.spec.funcArgsToScVals(method, args);
  const callee = { contract: client.options.contractId, method, args: values };
  const tx = await buildAsAccount(network, callee, signer, feePayer.publicKey());
  const { hash, result } = await submit(tx, feePayer);
  if (result.status !== "SUCCESS") throw new Error(`${method} failed in transaction ${hash}`);
  const value = result.returnValue && client.spec.funcResToNative(method, result.returnValue);
  return { hash, value: value as T };
}

// ---------- deployments.json ----------

export interface Deployment {
  network: "testnet";
  contracts: Record<string, { id: string; wasmHash: string; testOnly?: true }>;
  coins: Record<string, { asset: string; contract: string; testOnly: true }>;
  external: typeof external;
  /** Corridor's cash-out key, a signer of every payout account. */
  cashoutKey: string;
  transactions: { step: string; hash: string }[];
  /** Payments that arrived from other chains. `burn` is on `source`. */
  cctp?: { source: string; outcome: string; request: string; burn: string; relay: string }[];
  /** A request an agent paid with x402, through the service's intake account. */
  x402?: {
    request: string;
    payer: string;
    intake: string;
    created: string;
    transfer: string;
    payment: string;
  };
  /** Anchor payouts of the demo payee's smart account. */
  cashouts?: ({ outcome: string; request: string } & Record<string, string>)[];
  /** A16 is held rather than refused, so it has no error code. */
  attacks: { id: string; attack: string; error: string; code?: number; hash: string }[];
}

const deploymentsFile = `${root}deployments.json`;

export const loadDeployment = (): Deployment => JSON.parse(readFileSync(deploymentsFile, "utf8"));

export const saveDeployment = (d: Deployment) =>
  writeFileSync(deploymentsFile, `${JSON.stringify({ ...d, external }, null, 2)}\n`);

/** Edits the latest file, so scripts running side by side keep each other's results. */
export function updateDeployment(edit: (d: Deployment) => void) {
  const d = loadDeployment();
  edit(d);
  saveDeployment(d);
}

export const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

// ---------- Corridor requests ----------

/**
 * Creates a request for `usdc` (7 decimals) that stays open for `seconds`. Without a quote,
 * it asks one US cent per cent of USDC, and a floor 1% lower.
 */
export async function createRequest(
  router: Client,
  payee: Keypair,
  anchor: string,
  usdc: bigint,
  seconds = 3_600,
  fiat = { amount: usdc / 100_000n, floor: ((usdc / 100_000n) * 99n) / 100n },
) {
  const now = Math.floor(Date.now() / 1_000);
  return call<Uint8Array>(router, "create_request", {
    payee: payee.publicKey(),
    input: {
      fiat_code: "USD",
      fiat_amount: fiat.amount,
      fiat_floor: fiat.floor,
      usdc_required: usdc,
      anchor,
      quote_hash: new Uint8Array(32),
      quote_expires: BigInt(now + Math.min(seconds, 600)),
      request_expires: BigInt(now + seconds),
      max_slippage_bps: 100,
    },
  });
}

export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

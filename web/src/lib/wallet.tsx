// Who is using the app: a Stellar wallet through Stellar Wallets Kit, a passkey
// that owns a payout account, or a throwaway test wallet in this browser.
import {
  formDigest,
  formMessage,
  fromHex,
  keyProof,
  type Payee,
  type PayeeProof,
  submit,
  toHex,
} from "@corridor/sdk";
import {
  Asset,
  Keypair,
  Networks,
  Operation,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import { corridor, deployment } from "./corridor.ts";
import { createPasskey, pickPasskey, signWith } from "./passkey.ts";

const SESSION = "corridor.wallet";
const TEST_KEY = "corridor.test-wallet";

type Session =
  | { kind: "test"; address: string }
  | { kind: "kit"; address: string; id: string }
  /** `address` is the payout account itself. `id` and `publicKey` are hex. */
  | { kind: "passkey"; address: string; id: string; publicKey: string; sponsor: string };

export interface Wallet {
  address?: string;
  kind?: Session["kind"];
  /** The wallet as a payer. A passkey only owns a payout account, so it cannot pay. */
  payer?: string;
  /** The wallet as a payee, for the SDK to sign with. */
  payee?: Payee;
  /** Opens the wallet picker. Resolves to the address. */
  connect(): Promise<string>;
  /** Uses this browser's test wallet, creating and funding it the first time. */
  connectTest(): Promise<string>;
  /** Makes a passkey on this device, and the payout account it owns. */
  createPasskey(): Promise<string>;
  /** Signs in with a passkey made earlier. */
  signInWithPasskey(): Promise<string>;
  disconnect(): void;
  /** Asks the wallet to sign, sends the transaction and waits for the ledger. */
  send(tx: Transaction): Promise<{ hash: string; value?: xdr.ScVal }>;
  /** Signs that this wallet is the payee of request `id`, to open the anchor's form. */
  prove(id: string): Promise<PayeeProof>;
}

/** A wallet's signed message, which wallets give as base64 or hex, as hex. */
function signatureHex(signed: string): string {
  if (/^[0-9a-f]{128}$/i.test(signed)) return signed.toLowerCase();
  const bytes = Uint8Array.from(atob(signed), (c) => c.charCodeAt(0));
  if (bytes.length !== 64) throw new Error("The wallet's signature is not one Stellar uses.");
  return toHex(bytes);
}

/** Loaded on demand: most visitors never open the wallet picker. */
async function loadKit() {
  const [{ StellarWalletsKit }, { Networks: KitNetworks }, ...modules] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit/sdk"),
    import("@creit.tech/stellar-wallets-kit/types"),
    import("@creit.tech/stellar-wallets-kit/modules/varial").then((m) => new m.VarialModule()),
    import("@creit.tech/stellar-wallets-kit/modules/xbull").then((m) => new m.xBullModule()),
    import("@creit.tech/stellar-wallets-kit/modules/lobstr").then((m) => new m.LobstrModule()),
    import("@creit.tech/stellar-wallets-kit/modules/albedo").then((m) => new m.AlbedoModule()),
    import("@creit.tech/stellar-wallets-kit/modules/hana").then((m) => new m.HanaModule()),
  ]);
  StellarWalletsKit.init({ modules, network: KitNetworks.TESTNET });
  return StellarWalletsKit;
}
let kit: ReturnType<typeof loadKit> | undefined;
const getKit = () => (kit ??= loadKit());

function testKey(): Keypair {
  const saved = localStorage.getItem(TEST_KEY);
  const key = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) localStorage.setItem(TEST_KEY, key.secret());
  return key;
}

const accountExists = (address: string) =>
  corridor.network.server.getAccount(address).then(
    () => true,
    () => false,
  );

const Context = createContext<Wallet | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | undefined>(() => {
    try {
      return JSON.parse(localStorage.getItem(SESSION) ?? "null") ?? undefined;
    } catch {
      return undefined;
    }
  });
  const open = useCallback((next: Session | undefined) => {
    if (next) localStorage.setItem(SESSION, JSON.stringify(next));
    else localStorage.removeItem(SESSION);
    setSession(next);
  }, []);

  const wallet = useMemo<Wallet>(
    () => ({
      address: session?.address,
      kind: session?.kind,
      payer: session?.kind === "passkey" ? undefined : session?.address,
      payee:
        session?.kind === "passkey"
          ? {
              account: session.address,
              sponsor: session.sponsor,
              publicKey: fromHex(session.publicKey),
              sign: signWith(session.id),
            }
          : session?.address,
      async connect() {
        const { selectedModule, authModal } = await getKit().then((k) => ({
          selectedModule: () => k.selectedModule,
          authModal: () => k.authModal(),
        }));
        const { address } = await authModal();
        open({ kind: "kit", address, id: selectedModule().productId });
        return address;
      },
      async connectTest() {
        const address = testKey().publicKey();
        if (!(await accountExists(address))) await corridor.network.server.fundAddress(address);
        open({ kind: "test", address });
        return address;
      },
      async createPasskey() {
        const { id, publicKey } = await createPasskey();
        const { account, sponsor } = await corridor.createPasskeyAccount(fromHex(id), publicKey);
        open({ kind: "passkey", address: account, id, publicKey: toHex(publicKey), sponsor });
        return account;
      },
      async signInWithPasskey() {
        const id = await pickPasskey();
        const found = await corridor.findPasskeyAccount(fromHex(id));
        if (!found) throw new Error("This passkey has no Corridor account yet. Create a new one.");
        const { account, sponsor, publicKey } = found;
        open({ kind: "passkey", address: account, id, publicKey: toHex(publicKey), sponsor });
        return account;
      },
      disconnect() {
        if (session?.kind === "kit") void getKit().then((k) => k.disconnect());
        open(undefined);
      },
      async send(tx) {
        if (!session) throw new Error("Connect a wallet first");
        if (session.kind === "passkey") return corridor.sendSponsored(tx);
        if (session.kind === "test") {
          tx.sign(testKey());
          return submit(corridor.network, tx);
        }
        const k = await getKit();
        k.setWallet(session.id);
        const { signedTxXdr } = await k.signTransaction(tx.toXDR(), {
          networkPassphrase: Networks.TESTNET,
          address: session.address,
        });
        const signed = TransactionBuilder.fromXDR(signedTxXdr, Networks.TESTNET) as Transaction;
        return submit(corridor.network, signed);
      },
      async prove(id) {
        if (!session) throw new Error("Connect a wallet first");
        const at = Math.floor(Date.now() / 1_000);
        if (session.kind === "test") return keyProof(id, testKey(), at);
        if (session.kind === "passkey") {
          const assertion = await signWith(session.id)(formDigest(id, at));
          return { account: session.address, at, assertion: toHex(assertion) };
        }
        const k = await getKit();
        k.setWallet(session.id);
        const { signedMessage } = await k
          .signMessage(formMessage(id, at), {
            networkPassphrase: Networks.TESTNET,
            address: session.address,
          })
          .catch(() => {
            throw new Error(
              "This wallet cannot sign a message. Open the form from the Telegram bot, or use Varial or xBull.",
            );
          });
        return { wallet: session.address, at, signature: signatureHex(signedMessage) };
      },
    }),
    [session, open],
  );
  return <Context.Provider value={wallet}>{children}</Context.Provider>;
}

export function useWallet(): Wallet {
  const wallet = useContext(Context);
  if (!wallet) throw new Error("useWallet needs a WalletProvider");
  return wallet;
}

// ---------- test money ----------

const USDC = new Asset("USDC", deployment.external.usdcIssuer);
const TEST_AMOUNT = "20";

/** Lets the connected wallet hold USDC, so that it can receive a refund. */
export async function acceptUsdc(wallet: Wallet) {
  if (!wallet.address) throw new Error("Connect a wallet first");
  const source = await corridor.network.server.getAccount(wallet.address);
  const tx = new TransactionBuilder(source, { fee: "100000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .setTimeout(300)
    .build();
  await wallet.send(tx);
}

/** Lets the wallet hold USDC and buys some with test XLM. Swaps it for `coin` if asked. */
export async function getTestMoney(wallet: Wallet, coin = "USDC") {
  const { address } = wallet;
  if (!address) throw new Error("Connect a wallet first");
  await wallet.send(await buyUsdc(address, coin === "USDC" ? undefined : coin));
  if (coin === "USDC") return;
  const { contract } = deployment.coins[coin as keyof typeof deployment.coins];
  const half = 100_000_000n;
  await wallet.send(await corridor.swap(address, deployment.external.usdc, contract, half));
}

async function buyUsdc(address: string, alsoTrust?: string): Promise<Transaction> {
  const { server } = corridor.network;
  if (!(await accountExists(address))) await server.fundAddress(address);
  const builder = new TransactionBuilder(await server.getAccount(address), {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  });
  if (alsoTrust) {
    const { asset } = deployment.coins[alsoTrust as keyof typeof deployment.coins];
    const [code, issuer] = asset.split(":");
    builder.addOperation(Operation.changeTrust({ asset: new Asset(code, issuer) }));
  }
  return builder
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: "3000",
        destination: address,
        destAsset: USDC,
        destAmount: TEST_AMOUNT,
      }),
    )
    .setTimeout(300)
    .build();
}

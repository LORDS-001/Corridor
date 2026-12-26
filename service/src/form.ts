// Who may open the anchor's form for a payout: the payee alone, because the
// form's URL signs the payee in at the anchor.
//
// A payee proves it is the payee in one of three ways (see `PayeeProof`):
//   - a wallet key signs the message itself (the Telegram bot, test wallets);
//   - a wallet signs it the SEP-53 way, as Stellar wallets sign messages;
//   - a passkey signs the message's hash, as a WebAuthn challenge.
import { createHash, createPublicKey, verify } from "node:crypto";
import { formDigest, formMessage } from "@corridor/sdk";
import { Keypair, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import { BadRequest } from "./http.ts";

/** How far the signed time may be from now, in seconds. */
const LEEWAY = 300;

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest();
const refused = () => new BadRequest("Only the payee can open the anchor's form", 403);

/** What the check reads from the ledger. */
export interface Payees {
  /** The payout account a wallet owns. */
  payoutAccount(wallet: string): string;
  /** The passkey (65-byte P-256 key) that alone owns an account, if one does. */
  passkeyOf(account: string): Promise<Uint8Array | undefined>;
}

/**
 * Checks the proof in `body` for request `id`, and returns the payout account
 * it proves to be the signer's. The caller compares it with the request's payee.
 */
export async function provenAccount(
  id: string,
  body: Record<string, unknown>,
  payees: Payees,
  now = Date.now() / 1_000,
): Promise<string> {
  const { at } = body;
  if (!Number.isInteger(at) || Math.abs(now - Number(at)) > LEEWAY) {
    throw new BadRequest("`at` must be the time now, in seconds");
  }
  if (typeof body.account === "string") return passkeyAccount(id, Number(at), body, payees);

  const { wallet, signature } = body;
  if (typeof wallet !== "string" || !StrKey.isValidEd25519PublicKey(wallet)) {
    throw new BadRequest("`wallet` must be a Stellar account");
  }
  if (typeof signature !== "string" || !/^[0-9a-f]{128}$/.test(signature)) {
    throw new BadRequest("`signature` must be 64 bytes of lowercase hex");
  }
  const message = Buffer.from(formMessage(id, Number(at)));
  const sep53 = sha256(Buffer.concat([Buffer.from("Stellar Signed Message:\n"), message]));
  const key = Keypair.fromPublicKey(wallet);
  const sig = Buffer.from(signature, "hex");
  if (!key.verify(message, sig) && !key.verify(sep53, sig)) throw refused();
  return payees.payoutAccount(wallet);
}

/** P-256 public keys as SPKI: this header, then the 65-byte key. */
const SPKI_P256 = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");

async function passkeyAccount(
  id: string,
  at: number,
  body: Record<string, unknown>,
  payees: Payees,
): Promise<string> {
  const { account, assertion } = body;
  if (typeof account !== "string" || !StrKey.isValidContract(account)) {
    throw new BadRequest("`account` must be a payout account");
  }
  if (typeof assertion !== "string" || !/^([0-9a-f]{2})+$/.test(assertion)) {
    throw new BadRequest("`assertion` must be lowercase hex");
  }
  let signed: { authenticator_data: Buffer; client_data: Buffer; signature: Buffer };
  let client: { type?: string; challenge?: string };
  try {
    const fields = scValToNative(xdr.ScVal.fromXDR(Buffer.from(assertion, "hex")));
    signed = {
      authenticator_data: Buffer.from(fields.authenticator_data),
      client_data: Buffer.from(fields.client_data),
      signature: Buffer.from(fields.signature),
    };
    client = JSON.parse(signed.client_data.toString("utf8"));
  } catch {
    throw new BadRequest("`assertion` is not a passkey's signature");
  }
  const challenge = Buffer.from(formDigest(id, at)).toString("base64url");
  // The user was present: the first flag bit after the 32-byte domain hash.
  const present = (signed.authenticator_data[32] ?? 0) & 1;
  if (client.type !== "webauthn.get" || client.challenge !== challenge || !present) {
    throw refused();
  }
  const publicKey = await payees.passkeyOf(account).catch(() => undefined);
  if (!publicKey || signed.signature.length !== 64) throw refused();
  const ok = verify(
    "sha256",
    Buffer.concat([signed.authenticator_data, sha256(signed.client_data)]),
    {
      key: createPublicKey({
        key: Buffer.concat([SPKI_P256, publicKey]),
        format: "der",
        type: "spki",
      }),
      dsaEncoding: "ieee-p1363",
    },
    signed.signature,
  );
  if (!ok) throw refused();
  return account;
}

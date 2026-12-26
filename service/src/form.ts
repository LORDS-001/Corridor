// Who may open the anchor's form for a payout: the payee alone, because the
// form's URL signs the payee in at the anchor.
import { formMessage } from "@corridor/sdk";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { BadRequest } from "./http.ts";

/** How far the signed time may be from now, in seconds. */
const LEEWAY = 300;

/**
 * Checks that `wallet` signed request `id` at about `now`, and returns the
 * wallet. The caller then checks that the request pays this wallet's account.
 */
export function formSigner(
  id: string,
  body: Record<string, unknown>,
  now = Date.now() / 1_000,
): string {
  const { wallet, at, signature } = body;
  if (typeof wallet !== "string" || !StrKey.isValidEd25519PublicKey(wallet)) {
    throw new BadRequest("`wallet` must be a Stellar account");
  }
  if (!Number.isInteger(at) || Math.abs(now - Number(at)) > LEEWAY) {
    throw new BadRequest("`at` must be the time now, in seconds");
  }
  if (typeof signature !== "string" || !/^[0-9a-f]{128}$/.test(signature)) {
    throw new BadRequest("`signature` must be 64 bytes of lowercase hex");
  }
  const signed = Keypair.fromPublicKey(wallet).verify(
    Buffer.from(formMessage(id, Number(at))),
    Buffer.from(signature, "hex"),
  );
  if (!signed) throw new BadRequest("Only the payee can open the anchor's form", 403);
  return wallet;
}

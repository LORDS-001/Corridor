// Passkeys: turns what a browser returns into what webauthn_verifier reads.
import { hash, xdr } from "@stellar/stellar-sdk";
import { type PasskeySigner, struct } from "./account.ts";
import { concat, utf8 } from "./bytes.ts";

/** The payee of requests that a passkey signs: the account it owns, and how to reach it. */
export interface PasskeyOwner extends PasskeySigner {
  /** The payout account (C...). */
  account: string;
  /** The account (G...) that pays its network fees. */
  sponsor: string;
}

/** What `navigator.credentials.get` returns, in bytes. */
export interface Assertion {
  /** ECDSA signature in DER form. */
  signature: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
}

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const toBigInt = (bytes: Uint8Array) => bytes.reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);

function to32Bytes(n: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31, rest = n; i >= 0; i--, rest >>= 8n) out[i] = Number(rest & 0xffn);
  return out;
}

/** A DER signature as 64 bytes. Stellar accepts only the lower of the two valid `s`. */
export function compactSignature(der: Uint8Array): Uint8Array {
  const malformed = () => new Error("not a P-256 signature");
  let at = 2;
  const integer = () => {
    const [tag, length] = [der[at], der[at + 1]];
    const value = der.subarray(at + 2, at + 2 + length);
    if (tag !== 0x02 || !length || value.length !== length) throw malformed();
    at += 2 + length;
    const n = toBigInt(value);
    if (n === 0n || n >= P256_ORDER) throw malformed();
    return n;
  };
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw malformed();
  const [r, s] = [integer(), integer()];
  if (at !== der.length) throw malformed();
  return concat(to32Bytes(r), to32Bytes(s > P256_ORDER / 2n ? P256_ORDER - s : s));
}

/** The bytes the verifier contract expects as a signature: `WebAuthnSigData` as XDR. */
export const encodeAssertion = (a: Assertion): Uint8Array =>
  struct({
    authenticator_data: xdr.ScVal.scvBytes(a.authenticatorData),
    client_data: xdr.ScVal.scvBytes(a.clientDataJSON),
    signature: xdr.ScVal.scvBytes(compactSignature(a.signature)),
  }).toXDR();

/** The 65-byte key inside the 91-byte form that `getPublicKey()` returns. */
export function rawPublicKey(spki: Uint8Array): Uint8Array {
  const key = spki.subarray(-65);
  if (spki.length !== 91 || key[0] !== 0x04) throw new Error("not a P-256 public key");
  return key;
}

/** Ties a passkey to one account per router, so signing in needs no lookup table. */
export const passkeySalt = (credentialId: Uint8Array, router: string) =>
  hash(concat(utf8("corridor passkey account"), utf8(router), credentialId));

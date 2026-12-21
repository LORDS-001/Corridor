// This device's passkeys, through the browser's WebAuthn API.
import { fromHex, toHex } from "@corridor/sdk";
import { encodeAssertion, rawPublicKey } from "@corridor/sdk/passkey";

export const passkeysWork = () => typeof window !== "undefined" && !!window.PublicKeyCredential;

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

/** Asks the device to make a passkey for this site. */
export async function createPasskey() {
  const name = `Corridor account, ${new Date().toLocaleDateString()}`;
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: random(32),
      rp: { name: "Corridor" },
      user: { id: random(16), name, displayName: name },
      // P-256 is the kind of passkey signature Stellar can check.
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    },
  })) as PublicKeyCredential | null;
  const spki = (made?.response as AuthenticatorAttestationResponse | undefined)?.getPublicKey();
  if (!made || !spki) throw new Error("This device cannot make the kind of passkey Stellar uses.");
  return { id: toHex(new Uint8Array(made.rawId)), publicKey: rawPublicKey(new Uint8Array(spki)) };
}

const ask = async (challenge: Uint8Array, id?: string) =>
  (await navigator.credentials.get({
    publicKey: {
      challenge: new Uint8Array(challenge),
      userVerification: "required",
      allowCredentials: id ? [{ type: "public-key", id: new Uint8Array(fromHex(id)) }] : [],
    },
  })) as PublicKeyCredential | null;

/** Lets the person pick one of their passkeys. Resolves to its ID. */
export async function pickPasskey(): Promise<string> {
  const picked = await ask(random(32));
  if (!picked) throw new Error("No passkey was picked.");
  return toHex(new Uint8Array(picked.rawId));
}

/** Has a passkey approve one call. The device shows its own prompt. */
export const signWith = (id: string) => async (digest: Uint8Array) => {
  const signed = await ask(digest, id);
  if (!signed) throw new Error("The passkey did not sign.");
  const { signature, authenticatorData, clientDataJSON } =
    signed.response as AuthenticatorAssertionResponse;
  return encodeAssertion({
    signature: new Uint8Array(signature),
    authenticatorData: new Uint8Array(authenticatorData),
    clientDataJSON: new Uint8Array(clientDataJSON),
  });
};

// A passkey in software, for scripts and tests. It signs exactly as a phone or
// a security key would. The app uses the real thing.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { PasskeySigner } from "@corridor/sdk/account";
import { type Assertion, encodeAssertion, rawPublicKey } from "@corridor/sdk/passkey";

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest();

export function softwarePasskey(domain = "localhost") {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const assert = (challenge: Uint8Array): Assertion => {
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: Buffer.from(challenge).toString("base64url"),
        origin: `http://${domain}`,
        crossOrigin: false,
      }),
    );
    // The domain's hash, then flags: present (1) and verified (4), then a counter.
    const flags = Buffer.from([0b101, 0, 0, 0, 0]);
    const authenticatorData = Buffer.concat([sha256(Buffer.from(domain)), flags]);
    const signed = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    return { signature: sign("sha256", signed, privateKey), authenticatorData, clientDataJSON };
  };
  return {
    id: new Uint8Array(randomBytes(32)),
    publicKey: rawPublicKey(new Uint8Array(publicKey.export({ type: "spki", format: "der" }))),
    assert,
    sign: async (digest: Uint8Array) => encodeAssertion(assert(digest)),
  } satisfies { id: Uint8Array; assert: unknown } & Pick<PasskeySigner, "publicKey" | "sign">;
}

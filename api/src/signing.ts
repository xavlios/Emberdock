import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";

export interface ManifestSigner {
  sign(payload: string): string;
  /** Raw 32-byte Ed25519 public key, base64. The client pins this. */
  publicKey: string;
}

/** `keyBase64` is a PKCS#8 DER Ed25519 private key: openssl genpkey -algorithm ed25519 -outform DER | base64 */
export function createSigner(keyBase64: string): ManifestSigner {
  const privateKey: KeyObject = createPrivateKey({
    key: Buffer.from(keyBase64, "base64"),
    format: "der",
    type: "pkcs8",
  });
  if (privateKey.asymmetricKeyType !== "ed25519")
    throw new Error("MANIFEST_SIGNING_KEY must be Ed25519");
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return {
    sign: (payload) => sign(null, Buffer.from(payload, "utf8"), privateKey).toString("base64"),
    publicKey: spki.subarray(-32).toString("base64"),
  };
}

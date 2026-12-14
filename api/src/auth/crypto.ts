import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/** A random, URL-safe secret token (256 bits). */
export const newToken = () => randomBytes(32).toString("base64url");

/** What we store instead of a token: if the database leaks, the tokens still can't be used. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** AES-256-GCM, output "iv.tag.ciphertext" (base64url). */
export function encrypt(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(sealed: string, key: Buffer): string {
  const [iv, tag, data] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
  if (!iv || !tag || !data) throw new Error("malformed ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

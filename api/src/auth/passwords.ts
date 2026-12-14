import { hash, verify } from "@node-rs/argon2";

// argon2id with the library's defaults (OWASP-level memory/time cost).
export const hashPassword = (password: string) => hash(password);

// Verify against this when the email doesn't exist, so response time doesn't reveal which emails have accounts.
const DUMMY_HASH = await hash("not-a-real-password-just-burning-time");

export async function verifyPassword(stored: string | undefined, password: string) {
  return verify(stored ?? DUMMY_HASH, password).then((ok) => ok && stored !== undefined);
}

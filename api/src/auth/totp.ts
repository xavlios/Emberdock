import { Secret, TOTP } from "otpauth";

const totp = (secret: string, label = "") =>
  new TOTP({ issuer: "Emberdock", label, secret: Secret.fromBase32(secret) });

export const newTotpSecret = () => new Secret({ size: 20 }).base32;

export const totpUri = (secret: string, email: string) => totp(secret, email).toString();

/** Accepts the current code and one step either side, to allow for clock drift. */
export const checkTotp = (secret: string, code: string) =>
  totp(secret).validate({ token: code, window: 1 }) !== null;

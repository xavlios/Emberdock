import { randomInt } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Public IDs like app_7Kq2mXa9Lp: unguessable, URL-safe, easy to read out loud. */
export const publicId = (prefix: "app" | "bld", length = 12) =>
  `${prefix}_${Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;

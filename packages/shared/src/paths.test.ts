import { describe, expect, it } from "vitest";
import { isSafeRelativePath } from "./paths.js";

describe("isSafeRelativePath", () => {
  it.each(["game.exe", "data/level1.pak", "Assets/Textures/rock_01.png", ".config/settings.json"])(
    "allows %s",
    (p) => expect(isSafeRelativePath(p)).toBe(true),
  );

  it.each([
    "",
    "/etc/passwd",
    "../outside.dll",
    "data/../../outside.dll",
    "data/./file",
    "data//file",
    "C:/Windows/evil.dll",
    "data\\..\\evil.dll",
    "file.txt:stream",
    "nul",
    "data/CON.txt",
    "trailing.",
    "trailing ",
    "bad\u0000name",
  ])("rejects %j", (p) => expect(isSafeRelativePath(p)).toBe(false));
});
